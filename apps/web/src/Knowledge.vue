<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import Intake from './Intake.vue'
import KnowledgeMap from './KnowledgeMap.vue'
import ConflictReview from './ConflictReview.vue'
import KnowledgeSearch from './KnowledgeSearch.vue'
import KnowledgeSources from './KnowledgeSources.vue'
import type { CodeFile, CodeBody, Library, KnowledgeKind } from '@merowl/contracts'
import { request, RequestError } from './session'
import { toast } from './design/vue/overlay/toast'
import { confirmDialog } from './design/vue/overlay/manager'
const props = defineProps<{
  center?: boolean
  files: CodeFile[]
  api: string
  file?: CodeBody
  line: number
  commit: string
}>()
const emit = defineEmits<{ open: [file: string, line: number]; error: [e: unknown] }>()
const base = props.api + '/knowledge'
type Entry = Library['entries'][number]
type Question = Library['questions'][number]
const kinds: Record<KnowledgeKind, string> = {
  module: '模块职责',
  business: '业务规则',
  architecture: '架构约束',
  style: '编码规范',
}
const data = ref<Library>({ entries: [], questions: [], decisions: [], conflicts: [] }),
  busy = ref(false),
  message = ref(''),
  filter = ref(''),
  search = ref(''),
  archived = ref(false)
const tab = ref<'browse' | 'review' | 'write' | 'sources' | 'intake' | 'map'>('browse')
const blocked = computed(() => new Set(data.value.conflicts.flatMap((c) => [c.first, c.second])))
const eligible = computed(() => data.value.entries.filter((e) => e.active && !blocked.value.has(e.id)))
const readable = computed(
  () =>
    new Set(
      props.files.filter((f) => ['text', 'parsed', 'partial'].includes(f.status ?? '')).map((f) => f.fileId),
    ),
)
const covered = computed(
  () =>
    new Set(eligible.value.flatMap((e) => (e.fileId && readable.value.has(e.fileId) ? [e.fileId] : []))).size,
)
const coverage = computed(() =>
  readable.value.size ? Math.round((100 * covered.value) / readable.value.size) + '%' : '—',
)
const generation = ref(0)
const material = ref<{ id: string; name: string; line: number }>()
const original = ref<{ id: string; content: string; digest: string }>()
function manual(id: string, name: string, line: number, text: string) {
  start()
  material.value = { id, name, line }
  body.value = text
  focusEditor()
}
async function readSource(id: string) {
  try {
    original.value = await request(props.api + '/materials/' + id)
  } catch (e) {
    emit('error', e)
  }
}
const imported = ref<{ fileId: string; path: string; line: number }>()
const review = ref<Entry>()
const reviewList = computed(() => data.value.entries.filter((e) => e.reason))
const reasons = {
  lineage: '提交关系需要核对',
  changed: '来源内容已变更',
  missing: '来源已删除或不可读',
  unbound: '没有绑定可核验的文件',
}
function adopt(type: KnowledgeKind, text: string, source: { fileId: string; path: string; line: number }) {
  start()
  kind.value = type
  body.value = text
  imported.value = source
  bind.value = true
  focusEditor()
}
function moduleDraft(text: string) {
  start()
  kind.value = 'module'
  body.value = text
  focusEditor()
}
function verify(entry: Entry) {
  start()
  review.value = entry
  kind.value = entry.kind
  body.value = entry.body
  bind.value = !!entry.fileId
  focusEditor()
}
const pending = computed(() => data.value.questions.filter((q) => q.status === 'pending'))
const entries = computed(() =>
  data.value.entries.filter(
    (k) =>
      !k.reason &&
      k.active !== archived.value &&
      (!filter.value || filter.value === k.kind) &&
      [k.body, k.path].join(' ').toLowerCase().includes(search.value.trim().toLowerCase()),
  ),
)
const editing = ref<Entry>(),
  answer = ref<Question>(),
  kind = ref<KnowledgeKind>('business'),
  body = ref(''),
  bind = ref(false),
  input = ref<HTMLTextAreaElement>()
const anchor = computed(
  () =>
    imported.value ??
    review.value ??
    editing.value ??
    answer.value ??
    (props.file?.content
      ? { fileId: props.file.fileId, line: props.line, path: props.file.path }
      : undefined),
)
const names = computed(() =>
  props.file?.symbols
    .filter((s) => !['call', 'import', 'typeImport'].includes(s.kind))
    .slice(0, 6)
    .map((s) => s.name)
    .join('、'),
)
function start(entry?: Entry, q?: Question) {
  tab.value = 'write'
  material.value = undefined
  imported.value = undefined
  review.value = undefined
  editing.value = entry
  answer.value = q
  kind.value = entry?.kind ?? 'business'
  body.value = entry?.body ?? ''
  bind.value = !!(entry?.fileId || q?.fileId)
  message.value = ''
  if (entry || q) focusEditor()
}
function focusEditor() {
  setTimeout(() => input.value?.focus(), 0)
}
function rebind() {
  if (props.file?.content) {
    imported.value = { fileId: props.file.fileId, path: props.file.path, line: props.line }
    bind.value = true
  }
}
function draft() {
  start()
  kind.value = 'module'
  bind.value = true
  body.value = (props.file?.path + ' 包含 ' + names.value + '。').slice(0, 245)
  focusEditor()
}
async function load(change?: object) {
  if (busy.value) return
  busy.value = true
  message.value = ''
  try {
    if (change) {
      await request(base, 'POST', change)
      const previousTab = tab.value
      start()
      tab.value = previousTab === 'write' ? 'browse' : previousTab
      toast('已保存')
    }
    data.value = await request<Library>(base)
    generation.value++
  } catch (e) {
    if (e instanceof RequestError && e.status === 409)
      message.value = '已有相同知识或记录已变更，请刷新后重新核对。'
    else if (e instanceof RequestError && e.status === 422) message.value = '引用位置无效，请重新选择源码。'
    else emit('error', e)
  } finally {
    busy.value = false
  }
}
function submit() {
  const e = editing.value,
    a = anchor.value
  if (review.value) {
    void load({
      action: 'review',
      id: review.value.id,
      version: review.value.version,
      body: body.value.trim(),
      source: bind.value && a?.fileId ? { fileId: a.fileId, line: a.line } : undefined,
    })
    return
  }
  void load(
    e
      ? { action: 'edit', id: e.id, version: e.version, body: body.value.trim() }
      : {
          action: 'confirm',
          kind: kind.value,
          body: body.value.trim(),
          questionId: answer.value?.id,
          material: material.value ? { id: material.value.id, line: material.value.line } : undefined,
          source: bind.value && a?.fileId ? { fileId: a.fileId, line: a.line } : undefined,
        },
  )
}
function remove(item: Entry | Question) {
  const retire = 'version' in item
  confirmDialog({
    title: retire ? '停用这条知识？' : '忽略这个问题？',
    desc: retire
      ? '保留历史版本，后续分析不再引用，相关预览需重新生成。'
      : '同一快照、位置和问题不再重复提醒。',
    confirmText: retire ? '确认停用' : '确认忽略',
    onConfirm: ({ close }) => {
      close()
      void load(
        retire
          ? { action: 'retire', id: item.id, version: item.version }
          : { action: 'dismiss', id: item.id },
      )
    },
  })
}
onMounted(() => load())
</script>
<template>
  <div class="stack knowledge">
    <div v-if="!center" class="row">
      <h2>项目知识库</h2>
      <code>{{ commit.slice(0, 10) }}</code
      ><button class="link end" :disabled="busy" @click="load()">刷新</button>
    </div>
    <div v-if="message" role="alert">
      {{ message }} <button class="link" @click="load()">刷新知识</button>
    </div>
    <div class="metrics" v-if="center">
      <button class="panel" @click="tab = 'browse'">
        <small>可引用知识</small><strong>{{ eligible.length }}</strong
        ><small>共 {{ data.entries.length }} 条记录</small>
      </button>
      <button class="panel" @click="tab = 'sources'">
        <small>文件关联覆盖率</small><strong>{{ coverage }}</strong
        ><small>{{ covered }} / {{ readable.size }} 个可读文件</small>
      </button>
      <button class="panel" @click="tab = 'review'">
        <small>待确认与复核</small><strong>{{ pending.length + reviewList.length }}</strong
        ><small>我的提问 {{ pending.length }} · 变更 {{ reviewList.length }}</small>
      </button>
      <button class="panel" @click="tab = 'review'">
        <small>待裁决冲突</small
        ><strong :class="{ warning: data.conflicts.length }">{{ data.conflicts.length }}</strong
        ><small>{{ blocked.size }} 条规则暂停引用</small>
      </button>
    </div>
    <small v-else
      >可引用 {{ eligible.length }} 条 · 关联 {{ covered }} 个文件 · 变更待复核
      {{ reviewList.length }} 条</small
    >
    <div v-if="center" class="row views" role="group" aria-label="知识视图">
      <button class="secondary" :aria-pressed="tab === 'browse'" @click="tab = 'browse'">知识目录</button>
      <button class="secondary" :aria-pressed="tab === 'review'" @click="tab = 'review'">审核工作台</button>
      <button class="secondary" :aria-pressed="tab === 'sources'" @click="tab = 'sources'">扫描与导入</button>
      <button class="secondary" :aria-pressed="tab === 'write'" @click="tab = 'write'">维护知识</button>
      <button class="secondary" :aria-pressed="tab === 'intake'" @click="tab = 'intake'">资料与批次</button>
      <button class="secondary" :aria-pressed="tab === 'map'" @click="tab = 'map'">关系图</button>
    </div>
    <Intake
      v-if="center && tab === 'intake'"
      :api="api"
      :files="files"
      @manual="manual"
      @error="emit('error', $event)"
      @refresh="load()"
    />
    <KnowledgeMap
      v-if="center && tab === 'map'"
      :data="data"
      :api="api"
      @review="tab = 'review'"
      @open="(id, n) => emit('open', id, n)"
      @error="emit('error', $event)"
    />
    <KnowledgeSearch
      v-if="center && tab === 'browse'"
      :key="generation"
      :api="api"
      @open="(id, n) => emit('open', id, n)"
      @error="emit('error', $event)"
    />
    <ConflictReview
      v-if="center ? tab === 'review' : data.conflicts.length || data.decisions.length"
      :data="data"
      :busy="busy"
      @open="(id, n) => emit('open', id, n)"
      @resolve="load"
    />
    <KnowledgeSources
      v-if="!center || tab === 'sources'"
      :api="api"
      :commit="commit"
      :files="files"
      @open="(id, line) => emit('open', id, line)"
      @error="emit('error', $event)"
      @module="moduleDraft"
      @draft="adopt"
    />
    <section v-if="reviewList.length && (!center || tab === 'review')" class="panel box stack">
      <h3>变更待复核 · {{ reviewList.length }}</h3>
      <small>这些知识已暂停引用。请检查新提交并重新确认。</small>
      <article v-for="e in reviewList" :key="e.id">
        <b>{{ kinds[e.kind] }} · {{ e.reason && reasons[e.reason] }}</b>
        <p>{{ e.body }}</p>
        <small
          >来自 {{ e.origin?.commit.slice(0, 10) }} · {{ e.origin?.path ?? '快照级' }} · v{{
            e.origin?.version
          }}</small
        >
        <div class="row">
          <button v-if="e.fileId" class="link" @click="emit('open', e.fileId, 1)">查看新文件</button
          ><button class="secondary" @click="verify(e)">复核规则</button
          ><button class="link" @click="remove(e)">停用</button>
        </div>
      </article>
    </section>
    <div :class="{ columns: !center }" v-show="!center || tab === 'review' || tab === 'write'">
      <section v-show="!center || tab === 'review'" class="panel box stack">
        <h3>待确认 · {{ pending.length }}</h3>
        <small>仅显示本人分析中 AI 提出的问题。未确认内容不会作为规则引用。</small>
        <p v-if="!pending.length">
          {{ busy ? '正在读取…' : '当前没有待确认问题。完成问题分析后，可在这里补充业务背景。' }}
        </p>
        <article v-for="q in pending" :key="q.id">
          <p>{{ q.question }}</p>
          <button v-if="q.fileId && q.line" class="link" @click="emit('open', q.fileId, q.line)">
            报告依据 · {{ q.path }}:{{ q.line }}
          </button>
          <div class="row">
            <button class="secondary" @click="start(undefined, q)">回答并审核</button
            ><button class="link" :disabled="busy" @click="remove(q)">忽略</button>
          </div>
        </article>
        <details v-if="data.questions.length > pending.length">
          <summary>已处理 · {{ data.questions.length - pending.length }}</summary>
          <p v-for="q in data.questions.filter((x) => x.status !== 'pending')" :key="q.id">
            {{ q.status === 'answered' ? '已确认' : '已忽略' }} · {{ q.question }}
          </p>
        </details>
      </section>
      <form v-show="!center || tab === 'write'" class="panel box stack" @submit.prevent="submit">
        <h3>
          {{
            review
              ? '复核规则'
              : imported
                ? '审核导入草稿'
                : editing
                  ? '修订知识 · v' + editing.version
                  : answer
                    ? '确认回答'
                    : '新增知识'
          }}
        </h3>
        <p v-if="answer">{{ answer.question }}</p>
        <button
          class="link"
          v-if="names && !editing && !answer && !review && !imported"
          type="button"
          @click="draft"
        >
          从当前文件的定义起草模块职责
        </button>
        <div class="row" role="group" aria-label="知识类型">
          <button
            v-for="(label, key) in kinds"
            :key="key"
            type="button"
            class="secondary"
            :aria-pressed="kind === key"
            :disabled="!!editing || !!review"
            @click="kind = key"
          >
            {{ label }}
          </button>
        </div>
        <label
          >知识内容<textarea
            ref="input"
            v-model="body"
            class="anx-textarea"
            rows="4"
            required
            maxlength="300"
            placeholder="请写清适用条件、预期行为与例外，核对后再确认。"
          ></textarea>
        </label>
        <p v-if="review">
          检查实际依据。无绑定时将作为快照级规则保存。<button
            class="link"
            v-if="file?.content"
            type="button"
            @click="rebind"
          >
            改绑阅读器中的 {{ file.path }}:{{ line }}
          </button>
        </p>
        <small v-if="material">资料 · {{ material.name }} · 第 {{ material.line }} 行</small>
        <label v-if="anchor?.fileId"
          ><input type="checkbox" v-model="bind" :disabled="!!editing || !!review" /> 关联
          {{ anchor.path }}:{{ anchor.line }}</label
        >
        <small
          >后续版本将核对来源。确认后本项目管理员和所有者可见，可能随分析发送给模型。请勿填写凭证或敏感信息。</small
        >
        <div class="row">
          <button class="anx-btn primary" :disabled="busy || body.trim().length < 4">
            {{ review ? '确认继续适用' : editing ? '确认修订' : '确认入库' }}</button
          ><button type="button" class="link" @click="start()">清空</button>
        </div>
      </form>
    </div>
    <section v-if="!center || tab === 'browse'" class="panel box stack">
      <div class="row">
        <h3>{{ archived ? '已停用' : '已确认' }} · {{ entries.length }}</h3>
        <button class="link end" @click="archived = !archived">
          {{ archived ? '返回已确认' : '查看已停用' }}
        </button>
      </div>
      <div class="row">
        <input
          class="anx-input"
          v-model="search"
          placeholder="在下方列表中筛选正文或路径"
          aria-label="搜索知识"
        />
        <div class="row" role="group" aria-label="筛选类型">
          <button class="secondary" :aria-pressed="!filter" @click="filter = ''">全部类型</button
          ><button
            v-for="(label, key) in kinds"
            :key="key"
            class="secondary"
            :aria-pressed="filter === key"
            @click="filter = key"
          >
            {{ label }}
          </button>
        </div>
      </div>
      <p v-if="!entries.length && !busy">当前范围暂无知识。</p>
      <article v-for="e in entries" :key="e.id">
        <div class="row">
          <b>{{ kinds[e.kind] }} · v{{ e.version }}</b
          ><small>{{ new Date(e.updatedAt).toLocaleString() }}</small
          ><button v-if="e.fileId && e.line" class="link" @click="emit('open', e.fileId, e.line)">
            {{ e.path }}:{{ e.line }}
          </button>
        </div>
        <button class="link" v-if="e.materialId" @click="readSource(e.materialId)">
          {{ e.path }} · 第 {{ e.line }} 行
        </button>
        <details v-if="original && original.id === e.materialId" open>
          <summary>资料正文 · {{ original.digest.slice(0, 12) }}</summary>
          <p>{{ original.content }}</p>
        </details>
        <p>{{ e.body }}</p>
        <small class="warning" v-if="blocked.has(e.id)">待裁决 · 暂停引用</small>
        <small v-if="e.origin"
          >继承自 {{ e.origin.commit.slice(0, 10) }} · v{{ e.origin.version }} ·
          {{ e.origin.path ?? '快照级' }}</small
        >
        <details v-if="e.history.length">
          <summary>历史版本</summary>
          <p v-for="h in e.history" :key="h.version">v{{ h.version }} · {{ h.body }}</p>
        </details>
        <div v-if="e.active && !blocked.has(e.id)" class="row">
          <button class="link" @click="start(e)">修订</button
          ><button class="link" :disabled="busy" @click="remove(e)">停用</button>
        </div>
      </article>
    </section>
  </div>
</template>
<style scoped>
.metrics {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 12px;
}
.metrics button.panel {
  background: var(--surface);
  border: 1px solid var(--border);
  padding: 16px;
  text-align: left;
  cursor: pointer;
  color: inherit;
}
.metrics strong {
  display: block;
  font-size: 26px;
  line-height: 1.55;
  font-weight: 650;
}
.metrics button:hover,
.views button[aria-pressed='true'] {
  border-color: var(--purple-text);
  color: var(--purple-text);
}
@media (max-width: 530px) {
  .views {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
.warning {
  color: var(--warn-ink);
}
@media (max-width: 880px) {
  .metrics {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .metrics button.panel {
    padding: 10px;
  }
}

.knowledge {
  overflow-wrap: anywhere;
}
.columns {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 16px;
  align-items: start;
}
article {
  border-top: 1px solid var(--border);
  padding-top: 12px;
}
.row {
  flex-wrap: wrap;
}
p {
  white-space: pre-wrap;
  margin: 8px 0;
}
summary,
b {
  color: var(--purple-text);
}
summary {
  cursor: pointer;
}
input,
button {
  max-width: 100%;
}
button[aria-pressed='true'] {
  color: var(--purple-text);
  border-color: currentColor;
  font-weight: 600;
}
[role='alert'] {
  color: var(--danger);
}
@media (max-width: 820px) {
  .columns {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
