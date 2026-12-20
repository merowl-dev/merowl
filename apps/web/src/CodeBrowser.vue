<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import type { Repository, IndexHistory, CodeFile, CodeBody, CodeMatch, Evidence } from '@merowl/contracts'
import { request, RequestError } from './session'
import { directory, sourceLines, tokens, locationHash, parseHash } from './code-view'
import ModuleGraph from './ModuleGraph.vue'
import Knowledge from './Knowledge.vue'
import Investigate from './Investigate.vue'
import AskCode from './AskCode.vue'
import Icon from './design/vue/ui/Icon.vue'
import SegmentedControl from './design/vue/ui/SegmentedControl.vue'
import { confirmDialog } from './design/vue/overlay/manager'
import { toast } from './design/vue/overlay/toast'
const props = defineProps<{ base: string; repo: Repository }>()
const emit = defineEmits<{ back: []; refresh: []; error: [e: unknown] }>()
const tab = ref('source')
const tabs = [
  { value: 'source', label: '代码阅读' },
  { value: 'graph', label: '模块地图' },
  { value: 'ask', label: '代码问答' },
  { value: 'analysis', label: '问题分析' },
  { value: 'knowledge', label: '知识库' },
]
async function openLocation(id: string, line: number, last = line) {
  tab.value = 'source'
  await openFile(id, line, last)
  nextTick(() => reader.value?.scrollIntoView({ block: 'center' }))
}
const base = props.base + '/repositories/' + props.repo.id
const versions = ref<IndexHistory>(),
  selected = ref(''),
  target = ref(props.repo.ref)
const snapshot = computed(() => versions.value?.history.find((x) => x.id === selected.value))
const files = shallowRef<CodeFile[]>([]),
  folded = ref(new Set<string>()),
  tree = computed(() => directory(files.value, folded.value))
const file = shallowRef<CodeBody>(),
  lines = computed(() => sourceLines(file.value?.content ?? ''))
const start = ref(1),
  end = ref(1),
  anchor = ref(1),
  page = ref(0),
  jump = ref(1)
const chunk = 250,
  treeLimit = ref(300),
  extend = ref(false)

const labels: Record<string, string> = {
  java: 'Java',
  kotlin: 'Kotlin',
  javascript: 'JavaScript',
  typescript: 'TypeScript',
  tsx: 'TSX',
  python: 'Python',
  text: '文本',
}
const label = (value: string | null) => (value ? (labels[value] ?? value) : '')

const visibleLines = computed(() =>
  lines.value
    .slice(page.value * chunk, (page.value + 1) * chunk)
    .map((s, i) => ({ line: i + page.value * chunk + 1, pieces: tokens(s, file.value?.language ?? null) })),
)
const reader = ref<HTMLElement>()
const evidence = ref<Evidence>(),
  loading = ref(false),
  error = ref(''),
  sending = ref(false)
const query = ref(''),
  kind = ref('symbol'),
  matches = ref<CodeMatch[]>(),
  truncated = ref(false),
  finding = ref(false)
const kinds = [
  { label: '文件', value: 'path' },
  { label: '定义', value: 'symbol' },
  { label: '调用', value: 'call' },
  { label: '正文', value: 'text' },
]
const statusLabel = {
  binary: '二进制文件',
  oversize: '超过 256 KiB',
  unsupported: '不支持的编码',
  partial: '部分解析',
  text: '文本',
  parsed: '已解析',
}
const busy = computed(() => sending.value || ['queued', 'running'].includes(props.repo.jobStatus))
const api = computed(() => base + '/snapshots/' + selected.value)
const link = computed(
  () =>
    location.origin +
    location.pathname +
    location.search +
    locationHash(props.repo.id, selected.value, file.value?.fileId ?? '', start.value, end.value),
)
const languages = computed(() => [...new Set(files.value.map((x) => x.language).filter(Boolean))])
let epoch = 0,
  searchId = 0,
  viewId = 0,
  disposed = false
function fail(e: unknown) {
  if (disposed) return
  if (e instanceof RequestError && [401, 403, 404].includes(e.status)) {
    file.value = undefined
    files.value = []
    matches.value = undefined
    evidence.value = undefined
    emit('error', e)
    return
  }
  error.value =
    e instanceof RequestError && e.status === 422
      ? '请检查版本名或引用范围（上限 100 行、16 KiB）。'
      : '读取失败，请刷新后重试。'
}
function resetSearch() {
  searchId++
  matches.value = undefined
  finding.value = false
}
watch([kind, query], resetSearch)
function resetFile() {
  viewId++
  file.value = undefined
  evidence.value = undefined
  loading.value = false
}
function goBack() {
  clearHash()
  emit('back')
}
function clearHash() {
  history.replaceState(null, '', location.pathname + location.search)
}
async function load(goCurrent = false) {
  const seq = ++epoch
  error.value = ''
  try {
    const data = await request<IndexHistory>(base + '/snapshots')
    if (disposed || seq !== epoch) return
    versions.value = data
    const saved = parseHash(location.hash)
    if (!goCurrent && saved?.repo === props.repo.id) {
      if (!data.history.some((x) => x.id === saved.snapshot)) {
        error.value = '原快照不可用，未跳转到其他提交。'
        return
      }
      await select(saved.snapshot, saved)
    } else if (data.current) await select(data.current)
  } catch (e) {
    if (seq === epoch) fail(e)
  }
}
async function select(id: string, position?: ReturnType<typeof parseHash>) {
  const seq = ++epoch
  resetSearch()
  resetFile()
  treeLimit.value = 300
  extend.value = false
  folded.value.clear()
  files.value = []
  tab.value = 'source'
  selected.value = id
  query.value = ''
  error.value = ''
  if (!position) clearHash()
  const chosen = versions.value?.history.find((v) => v.id === id)
  if (chosen) target.value = chosen.ref
  try {
    const response = await request<{ items: CodeFile[] }>(api.value + '/tree')
    if (disposed || seq !== epoch) return
    files.value = response.items
    if (position) {
      if (!files.value.some((x) => x.fileId === position.file)) {
        error.value = '原文件不可用。'
        return
      }
      await openFile(position.file, position.line, position.end)
    } else {
      const first =
        files.value.find((x) => x.status === 'parsed') ?? files.value.find((x) => x.status === 'text')
      if (first) await openFile(first.fileId)
    }
  } catch (e) {
    if (seq === epoch) fail(e)
  }
}
function pick(n: number, last = n) {
  if (!file.value) return
  const max = Math.max(1, lines.value.length)
  if (!Number.isInteger(n) || n < 1 || n > max || last < n || last > max) {
    error.value = '行号超出当前文件范围。'
    return
  }
  error.value = ''
  evidence.value = undefined
  start.value = n
  end.value = last
  jump.value = n
  page.value = Math.floor((n - 1) / chunk)
  if (location.hash.startsWith('#code/')) history.replaceState(null, '', link.value)
  nextTick(() => {
    const el = reader.value?.querySelector<HTMLElement>('[data-line="' + n + '"]')
    if (reader.value && el) reader.value.scrollTop = Math.max(0, el.offsetTop - 80)
  })
}
function highlight(n: number, shift: boolean) {
  if (!shift && !extend.value) anchor.value = n
  pick(Math.min(anchor.value, n), Math.max(anchor.value, n))
}
async function openFile(id: string, line = 1, last = line) {
  resetFile()
  loading.value = true
  error.value = ''
  const seq = viewId
  try {
    const data = await request<CodeBody>(api.value + '/files/' + id)
    if (disposed || seq !== viewId) return
    file.value = data
    anchor.value = line
    pick(line, last)
  } catch (e) {
    if (seq === viewId) fail(e)
  } finally {
    if (seq === viewId) loading.value = false
  }
}
async function search() {
  if (!query.value.trim() || finding.value) return
  const seq = ++searchId
  finding.value = true
  error.value = ''
  try {
    const data = await request<{ items: CodeMatch[]; truncated: boolean }>(api.value + '/search', 'POST', {
      kind: kind.value,
      query: query.value,
    })
    if (disposed || seq !== searchId) return
    matches.value = data.items
    truncated.value = data.truncated
  } catch (e) {
    if (seq === searchId) fail(e)
  } finally {
    if (seq === searchId) finding.value = false
  }
}
async function cite() {
  if (!file.value) return
  error.value = ''
  const seq = viewId,
    a = start.value,
    b = end.value
  try {
    const data = await request<Evidence>(api.value + '/files/' + file.value.fileId + '/evidence', 'POST', {
      startLine: a,
      endLine: b,
    })
    if (!disposed && seq === viewId && a === start.value && b === end.value) evidence.value = data
  } catch (e) {
    if (seq === viewId) fail(e)
  }
}
async function copy() {
  if (!evidence.value) return
  try {
    await navigator.clipboard.writeText(JSON.stringify({ ...evidence.value, url: link.value }, null, 2))
    toast('已复制证据与版本链接')
  } catch {
    error.value = '剪贴板不可用，请手动选中内容。'
  }
}
function update() {
  const ref = target.value.trim()
  if (busy.value || !ref) return
  confirmDialog({
    title: '建立源码索引？',
    desc:
      '将 ' +
      ref +
      ' 中未排除的 UTF-8 文本及符号保存在本机数据库，仅限本空间的所有者与管理员查看。请确认仓库可信且有权处理。不会调用模型或写入仓库。',
    confirmText: '确认建立',
    onConfirm: ({ close }) => {
      close()
      if (disposed || busy.value) return
      sending.value = true
      error.value = ''
      request(base + '/indexes', 'POST', { ref, includeSource: true }, undefined, {
        'Idempotency-Key': crypto.randomUUID(),
      })
        .then(() => {
          if (!disposed) {
            toast('索引任务已登记')
            emit('refresh')
          }
        })
        .catch(fail)
        .finally(() => (sending.value = false))
    },
  })
}
watch(
  () => [props.repo.jobStatus, props.repo.taskId],
  () => {
    if (props.repo.jobStatus === 'succeeded') void load(true)
  },
)
onMounted(() => load())
onBeforeUnmount(() => {
  disposed = true
  epoch++
  resetFile()
  resetSearch()
})
</script>
<template>
  <div class="stack browser">
    <div class="row">
      <button class="link" @click="goBack()"><Icon name="folder" />仓库列表</button
      ><span class="faint">/</span><b>{{ repo.github?.fullName ?? repo.mountKey }}</b
      ><small class="end">{{ repo.github ? 'GitHub' : '本地' }} · 只读</small>
    </div>
    <section class="panel box stack">
      <div class="row wrap">
        <h2>{{ repo.github?.fullName ?? repo.mountKey }}</h2>
        <span class="count">{{ snapshot?.ref || repo.ref }}</span>
        <form class="row end wrap" @submit.prevent="update">
          <input
            class="anx-input ref"
            aria-label="目标版本"
            v-model.trim="target"
            maxlength="180"
            required
            placeholder="HEAD、分支或标签"
          />
          <button class="anx-btn primary" :disabled="busy || !target">
            <Icon name="refresh" />{{ busy ? '索引中…' : snapshot?.stats ? '增量更新' : '建立源码索引' }}
          </button>
        </form>
      </div>
      <div v-if="snapshot" class="stack">
        <div class="row wrap">
          <code class="oid">{{ snapshot.commit }}</code
          ><span class="badge" :class="selected === versions?.current ? 'done' : 'review'">{{
            selected === versions?.current ? '当前快照' : '历史快照'
          }}</span>
        </div>
        <small
          >{{ snapshot.ref }} · {{ new Date(snapshot.indexedAt).toLocaleString() }} ·
          {{ files.length }} 个文件 · {{ languages.map(label).join(' / ') || '仅文件清单' }}</small
        >
        <div v-if="snapshot.stats" class="row wrap">
          <span>新增 {{ snapshot.stats.added }}</span
          ><span>变更 {{ snapshot.stats.modified }}</span
          ><span>移除 {{ snapshot.stats.deleted }}</span> <span>复用 {{ snapshot.stats.reused }}</span
          ><span>新处理 {{ snapshot.stats.computed }}</span
          ><span>跳过 {{ snapshot.stats.skipped }}</span>
        </div>
        <p v-else>当前只有目录清单。确认建立源码索引后可阅读、检索和引用。</p>
      </div>
      <details v-if="versions">
        <summary>切换快照 · {{ versions.history.length }}</summary>
        <div class="choices">
          <button
            v-for="v in versions.history"
            :key="v.id"
            :aria-pressed="v.id === selected"
            @click="select(v.id)"
          >
            {{ v.ref }} · {{ v.commit.slice(0, 9) }} · {{ new Date(v.indexedAt).toLocaleString() }}
            {{ v.stats ? '' : '清单' }}
          </button>
        </div>
      </details>
      <p v-if="busy">正在后台解析。完成前可以继续查看已发布的快照。</p>
      <p v-if="repo.failure" role="alert">
        上次索引失败（{{ repo.failure }}），已保留可用快照。请检查版本和挂载。
      </p>
    </section>
    <div role="alert" v-if="error">{{ error }}</div>
    <template v-if="selected">
      <SegmentedControl v-if="snapshot?.stats" v-model="tab" :options="tabs" />
      <Knowledge
        :files="files"
        v-if="tab === 'knowledge' && snapshot?.stats"
        :key="selected"
        :api="api"
        :file="file"
        :line="start"
        :commit="snapshot.commit"
        @open="openLocation"
        @error="fail"
      />
      <ModuleGraph
        v-if="tab === 'graph' && snapshot?.stats"
        :key="selected"
        :api="api"
        :files="files"
        :current="file?.path"
        @open="openLocation"
        @error="fail"
      />
      <KeepAlive :max="1" :key="selected"
        ><AskCode
          v-if="tab === 'ask' && snapshot?.stats"
          :key="selected"
          :api="api"
          :file="file"
          :commit="snapshot.commit"
          :line="start"
          @open="openLocation"
          @error="fail"
      /></KeepAlive>
      <KeepAlive :max="1" :key="'analysis-' + selected">
        <Investigate
          v-if="tab === 'analysis' && snapshot?.stats"
          :key="selected"
          :api="api"
          :file="file"
          :commit="snapshot.commit"
          :line="start"
          @open="openLocation"
          @error="fail"
        />
      </KeepAlive>
    </template>
    <section v-if="selected" v-show="tab === 'source' || !snapshot?.stats" class="panel explorer">
      <aside>
        <form class="stack" @submit.prevent="search">
          <SegmentedControl v-model="kind" :options="kinds" />
          <div class="row">
            <input
              v-model="query"
              required
              maxlength="128"
              class="anx-input"
              aria-label="代码检索"
              :placeholder="kind === 'path' ? '查找文件路径' : '输入关键词，回车检索'"
            /><button class="icon" aria-label="搜索代码" :disabled="finding"><Icon name="search" /></button>
          </div>
        </form>
        <div class="files" v-if="matches">
          <div class="row">
            <small
              >{{ matches.length }}{{ truncated ? '+' : '' }} 条{{
                kind === 'call' ? '调用候选' : '结果'
              }}</small
            ><button class="link end" @click="query = ''">目录树</button>
          </div>
          <p v-if="!matches.length">没有结果，请检查关键词或快照范围。</p>
          <button
            class="match"
            v-for="(m, i) in matches"
            :key="i"
            @click="openFile(m.fileId, m.line, m.endLine)"
          >
            <b>{{ m.path }}:{{ m.line }}</b
            ><small>{{ m.preview }}</small>
          </button>
        </div>
        <div class="files" v-else>
          <small v-if="!tree.length">此快照没有可见文件。</small>
          <button
            v-for="n in tree.slice(0, treeLimit)"
            :key="n.path"
            class="node"
            :title="n.path"
            :style="{ paddingLeft: 8 + Math.min(8, n.depth) * 14 + 'px' }"
            :aria-expanded="n.file ? undefined : !folded.has(n.path)"
            :aria-current="n.file && file?.fileId === n.file.fileId ? 'true' : undefined"
            @click="
              n.file
                ? openFile(n.file.fileId)
                : folded.has(n.path)
                  ? folded.delete(n.path)
                  : folded.add(n.path)
            "
          >
            <Icon :name="n.file ? 'file' : 'folder'" :size="15" /><span>{{ n.title }}</span>
          </button>
          <button v-if="tree.length > treeLimit" class="link" @click="treeLimit += 300">
            继续显示（余 {{ tree.length - treeLimit }} 项）
          </button>
        </div>
      </aside>
      <div class="reader">
        <p class="empty" v-if="!file">{{ loading ? '读取中…' : '从左侧目录或搜索结果选择文件' }}</p>
        <template v-else>
          <div class="fileHead row wrap">
            <Icon name="code" /><strong>{{ file.path }}</strong
            ><small
              >{{ label(file.language) }} · {{ file.status ? statusLabel[file.status] : '仅清单' }}</small
            >
          </div>
          <p v-if="file.content === null" class="empty">当前快照未保存该文件正文。</p>
          <p v-else-if="!lines.length" class="empty">空文件</p>
          <template v-else>
            <div class="row wrap fileHead">
              <form class="row" @submit.prevent="pick(jump)">
                <input
                  v-model.number="jump"
                  type="number"
                  class="anx-input goto"
                  aria-label="跳转行号"
                  min="1"
                  :max="lines.length"
                  required
                /><button class="link">跳行</button><small>共 {{ lines.length }} 行</small>
              </form>
              <button class="link" :aria-pressed="extend" @click="extend = !extend">
                {{ extend ? '结束多选' : '多行选择' }}</button
              ><span class="end">L{{ start }}{{ end !== start ? '–' + end : '' }}</span>
              <button class="secondary" @click="cite">生成引用</button>
            </div>
            <details v-if="file.symbols.length">
              <summary>符号与调用候选 · {{ file.symbols.length }}</summary>
              <div class="outline">
                <button v-for="(s, i) in file.symbols" :key="i" class="link" @click="pick(s.line, s.endLine)">
                  L{{ s.line }} · {{ s.kind === 'call' ? '调用候选' : s.kind }} ·
                  {{ s.owner ? s.owner + '.' : '' }}{{ s.name }}
                </button>
              </div>
            </details>
            <div v-if="evidence" class="proof stack" aria-live="polite">
              <b>证据 · {{ evidence.path }}:{{ start }}{{ end !== start ? '–' + end : '' }}</b
              ><code>{{ evidence.excerpt }}</code>
              <small>SHA-256 · {{ evidence.digest }}</small>
              <div class="row wrap">
                <a class="link" :href="link" target="_blank" rel="noopener noreferrer">在新标签回查</a>
                <button class="link end" @click="copy"><Icon name="copy" />复制证据</button>
              </div>
            </div>
            <div ref="reader" class="source" tabindex="0" aria-label="代码阅读器">
              <div
                v-for="l in visibleLines"
                :key="l.line"
                :data-line="l.line"
                :class="{ marked: l.line >= start && l.line <= end }"
              >
                <button :aria-label="'选择第 ' + l.line + ' 行'" @click="highlight(l.line, $event.shiftKey)">
                  {{ l.line }}</button
                ><span v-for="(part, i) in l.pieces" :key="i" :class="part.style">{{ part.value }}</span>
              </div>
            </div>
            <div class="fileHead row wrap">
              <small>点击行号选取，Shift 或多行选择可扩展范围</small>
              <button class="link end" v-if="page > 0" @click="pick((page - 1) * chunk + 1)">上一页</button>
              <button
                class="link"
                v-if="(page + 1) * chunk < lines.length"
                @click="pick((page + 1) * chunk + 1)"
              >
                下一页
              </button>
            </div>
          </template>
        </template>
      </div>
    </section>
  </div>
</template>
<style scoped>
.wrap {
  flex-wrap: wrap;
}
.ref {
  max-width: 174px;
  width: 100%;
  height: 37px;
}
.browser {
  overflow-wrap: anywhere;
}
.browser code {
  font-size: 13px;
}
.browser .oid {
  font-size: 12px;
}
.source button:focus-visible {
  outline-offset: -2px;
}
.link[aria-pressed='true'] {
  background: var(--soft);
  padding: 4px;
  border-radius: 5px;
}
.browser [role='alert'] {
  color: var(--danger);
}
.explorer {
  display: grid;
  grid-template-columns: 280px minmax(0, 1fr);
  overflow: hidden;
}
.explorer aside {
  border-right: 1px solid var(--border);
  background: var(--side);
  padding: 13px;
}
.explorer aside form {
  gap: 10px;
}
.explorer aside input {
  min-width: 0;
  flex: 1;
}
.files {
  margin-top: 14px;
  max-height: 64vh;
  overflow: auto;
}
.files .node,
.match {
  display: flex;
  align-items: center;
  gap: 7px;
  text-align: left;
  padding: 7px 8px;
  width: 100%;
  border-radius: 6px;
  font-size: 13px;
}
.node span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.files button:hover,
.node[aria-current='true'] {
  color: var(--purple-text);
  background: var(--soft);
}
.files .match {
  display: grid;
  margin-top: 6px;
}
.files p {
  font-size: 13px;
  color: var(--muted-text);
  margin-top: 12px;
}
.reader {
  min-width: 0;
  min-height: 380px;
}
.fileHead,
.reader details {
  padding: 12px 16px;
  border-bottom: 1px solid var(--border);
  font-size: 13px;
}
summary {
  cursor: pointer;
  color: var(--purple-text);
  font-size: 13px;
}
summary + div {
  margin-top: 10px;
}
.outline {
  display: grid;
  max-height: 176px;
  gap: 6px;
  overflow: auto;
}
.goto {
  width: 82px;
  height: 30px;
  font-family: var(--font-mono);
}
.proof {
  padding: 15px;
  background: var(--soft);
  gap: 10px;
}
.proof code {
  white-space: pre-wrap;
  max-height: 130px;
  overflow: auto;
}
.source {
  position: relative;
  max-height: 56vh;
  overflow: auto;
  font: 13px/24px var(--font-mono);
  padding-block: 10px;
  tab-size: 4;
}
.source div {
  width: max-content;
  min-width: 100%;
  white-space: pre;
  padding-right: 16px;
}
.source button {
  position: sticky;
  left: 0;
  background: var(--surface);
  width: 60px;
  color: var(--muted-text);
  font: inherit;
  text-align: right;
  padding-right: 14px;
  margin-right: 14px;
  border-right: 1px solid var(--border);
}
.source button:hover {
  color: var(--acid);
}
.marked,
.marked button {
  background: var(--soft);
  color: var(--purple-text);
}
.keyword {
  color: var(--purple-text);
  font-weight: 600;
}
.str {
  color: var(--ok-ink);
}
.comment {
  color: var(--muted-text);
  font-style: italic;
}
.num {
  color: var(--warn-ink);
}
@media (max-width: 470px) {
  .browser :deep(.anx-segmented__opt) {
    padding-inline: 3px;
    font-size: 12px;
  }
}
@media (max-width: 820px) {
  .explorer {
    grid-template-columns: minmax(0, 1fr);
  }
  .files {
    max-height: 200px;
  }
  .explorer aside {
    border-right: 0;
    border-bottom: 1px solid var(--border);
  }
  .browser form.end {
    margin-left: 0 !important;
  }
  .ref {
    max-width: 140px;
  }
  .source button {
    width: 43px;
    padding-right: 6px;
    margin-right: 6px;
  }
  .fileHead {
    padding: 10px;
  }
  .reader {
    min-height: 120px;
  }
}
</style>
