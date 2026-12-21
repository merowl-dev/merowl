<script setup lang="ts">
import { computed, ref, onMounted, onBeforeUnmount } from 'vue'
import type { Catalog, GithubIssue, IndexHistory, IssueCase, Repository } from '@merowl/contracts'
import { request, RequestError } from './session'
import { locationHash } from './code-view'
import Investigate from './Investigate.vue'
import { confirmDialog } from './design/vue/overlay/manager'
import { similarIssues } from './related-issues'
const reviewers = ref<{ id: string; login: string }[]>([])
const reviewer = ref('')
const similar = computed(() => (ticket.value ? similarIssues(ticket.value, issues.value) : []))
const props = defineProps<{ space: string }>()
const emit = defineEmits<{ error: [e: unknown]; open: [hash: string]; github: [] }>()
const repos = ref<Repository[]>([]),
  repo = ref<Repository>(),
  issues = ref<GithubIssue[]>([]),
  ticket = ref<GithubIssue>(),
  cases = ref<IssueCase[]>([]),
  history = ref<IndexHistory>()
const loading = ref(true),
  error = ref(''),
  filter = ref(''),
  state = ref('open'),
  writes = ref(false),
  note = ref(''),
  active = ref(''),
  tab = ref<'list' | 'approval'>('list'),
  busy = ref(false)
const base = 'workspaces/' + props.space + '/repositories'
const api = computed(() => base + '/' + repo.value?.id)
const snapshot = computed(() => history.value?.history.find((x) => x.id === history.value?.current))
const list = computed(() =>
  issues.value.filter(
    (i) =>
      (state.value === 'all' || state.value === i.state) &&
      [i.number, i.title, i.author, ...i.labels]
        .join(' ')
        .toLowerCase()
        .includes(filter.value.trim().toLowerCase()),
  ),
)
const assigned = computed(() => cases.value.filter((c) => c.assigned && c.status === 'review' && !c.stale))
const pending = computed(() => cases.value.filter((c) => !c.stale && c.status === 'review'))
const followUp = computed(() =>
  cases.value.filter(
    (c) =>
      c.status === 'unknown' ||
      (!c.stale &&
        (c.status === 'review' ||
          c.status === 'draft' ||
          c.status === 'rejected' ||
          c.decisions[0]?.action === 'blocked')),
  ),
)
const actions: Record<string, string> = {
  submit: '提交审批',
  reject: '退回修改',
  approve: '批准本版',
  publish: '登记发布',
  published: '平台请求成功',
  blocked: '写入前停止，请核对配置及远端版本',
  partial: '标签请求已成功，评论结果待核查',
  uncertain: '写入结果未知',
  verify: '人工确认已发布',
}
function focusPending(c: IssueCase) {
  tab.value = 'approval'
  pick(c)
}
const displayed = computed(() =>
  tab.value === 'approval' ? cases.value : cases.value.filter((c) => c.number === ticket.value?.number),
)
const chosen = computed(() => displayed.value.find((c) => c.id === active.value) ?? displayed.value[0])
const labels = ['bug', 'enhancement', 'question', 'documentation', 'needs-triage', 'help wanted']
const priorities = ['P0', 'P1', 'P2', 'P3'] as const
const kinds = {
  bug: '缺陷',
  feature: '需求',
  question: '咨询',
  docs: '文档',
  security: '安全',
  other: '其他',
}
const stages = {
  draft: '待整理',
  review: '待审批',
  approved: '已批准',
  rejected: '已退回',
  publishing: '待发布',
  published: '已发布',
  unknown: '需核查远端',
}
let generation = 0
onBeforeUnmount(() => generation++)
function fail(e: unknown) {
  if (e instanceof RequestError && [401, 403, 404].includes(e.status) && e.code !== 'PUBLISH_DENIED') {
    ticket.value = undefined
    cases.value = []
    emit('error', e)
  }
  const messages: Record<string, string> = {
    INVALID_REVIEWER: '该审批人已不可用，请刷新后重新选择。',
    UNSAFE_REPLY: '请选择至少一项动作。回复请删除链接、提及和敏感信息。',
    ISSUE_STALE: 'Issue 或快照已变化，请刷新后重新分析。',
    PUBLISH_DENIED: '发布未授权。请核对机器人、安装权限和审批版本。',
    STATE_DENIED: '当前状态不允许此操作。',
  }
  error.value =
    e instanceof RequestError
      ? (messages[e.code] ?? '状态可能已变化，请刷新核对。')
      : '请求未完成，请核对服务状态。'
}
async function loadCases() {
  const path = api.value
  try {
    const data = await request<{
      items: IssueCase[]
      writes: boolean
      reviewers: { id: string; login: string }[]
    }>(path + '/issues/cases')
    if (path === api.value) {
      cases.value = data.items
      reviewers.value = data.reviewers
      reviewer.value = ''
      writes.value = data.writes
    }
  } catch (e) {
    if (path === api.value) fail(e)
  }
}
async function load(r?: Repository) {
  const n = ++generation
  loading.value = true
  error.value = ''
  ticket.value = undefined
  cases.value = []
  issues.value = []
  active.value = ''
  note.value = ''
  history.value = undefined
  try {
    const data = await request<Catalog>(base)
    if (n !== generation) return
    repos.value = data.items.filter((x) => x.github && x.status === 'active')
    repo.value = repos.value.find((x) => x.id === (r ?? repo.value)?.id) ?? repos.value[0]
    if (!repo.value) return
    const [rows, versions] = await Promise.all([
      request<{ items: GithubIssue[] }>(api.value + '/github/issues'),
      request<IndexHistory>(api.value + '/snapshots'),
      loadCases(),
    ])
    if (n !== generation) return
    issues.value = rows.items
    history.value = versions
  } catch (e) {
    if (n === generation) fail(e)
  } finally {
    if (n === generation) loading.value = false
  }
}
async function show(i: GithubIssue) {
  reviewer.value = ''
  const n = ++generation
  error.value = ''
  active.value = ''
  note.value = ''
  ticket.value = undefined
  try {
    const t = await request<GithubIssue>(api.value + '/github/issues/' + i.number)
    if (n === generation) ticket.value = t
  } catch (e) {
    if (n === generation) fail(e)
  }
}
function pick(c: IssueCase) {
  reviewer.value = ''
  active.value = c.id
  note.value = ''
  error.value = ''
}
async function act(c: IssueCase, action: 'submit' | 'approve' | 'reject' | 'publish' | 'verify') {
  if (busy.value) return
  const path = api.value
  const body =
    action === 'submit'
      ? {
          reviewer: reviewer.value || undefined,
          kind: c.kind,
          priority: c.priority,
          reply: c.reply,
          labels: c.labels,
        }
      : action === 'publish'
        ? { confirmed: true }
        : { note: note.value }
  busy.value = true
  error.value = ''
  try {
    await request(path + '/issues/cases/' + c.id, 'POST', { version: c.version, action, ...body })
    if (path === api.value) {
      note.value = ''
      await loadCases()
    }
  } catch (e) {
    fail(e)
  } finally {
    busy.value = false
  }
}
function publish(c: IssueCase) {
  confirmDialog({
    title: '将已批准内容写入 GitHub？',
    desc:
      repo.value?.github?.fullName +
      ' #' +
      c.number +
      ' · v' +
      c.version +
      '。将按照已批准内容添加标签或发布公开评论，已发送的操作无法自动撤回。',
    confirmText: '确认发布到 GitHub',
    onConfirm: ({ close }) => {
      close()
      void act(c, 'publish')
    },
  })
}
function open(file: string, start: number, end: number) {
  if (repo.value && snapshot.value)
    emit('open', locationHash(repo.value.id, snapshot.value.id, file, start, end))
}
onMounted(() => load())
</script>
<template>
  <div class="stack issue-hub">
    <div class="row">
      <button
        class="secondary"
        v-for="r in repos"
        :key="r.id"
        :aria-pressed="repo?.id === r.id"
        @click="load(r)"
      >
        {{ r.github?.fullName }}
      </button>
      <button class="link end" @click="emit('github')">同步管理</button>
      <button class="link" :disabled="loading || busy" @click="load()">刷新</button>
    </div>
    <div class="row">
      <button class="secondary" :aria-pressed="tab === 'list'" @click="tab = 'list'">
        Issue 列表 · {{ issues.length }}</button
      ><button class="secondary" :aria-pressed="tab === 'approval'" @click="tab = 'approval'">
        审批与记录 · {{ pending.length }} 待审
      </button>
      <small class="end">{{ writes ? '发布仍需核验安装与机器人权限' : '平台写入已关闭' }}</small>
    </div>
    <div v-if="followUp.length" role="status" class="row">
      <strong>待处理 · {{ followUp.length }}</strong>
      <button v-for="c in followUp.slice(0, 5)" :key="c.id" class="secondary" @click="focusPending(c)">
        #{{ c.number }} · {{ c.decisions[0]?.action === 'blocked' ? '发布受阻' : stages[c.status] }} · v{{
          c.version
        }}
      </button>
    </div>
    <div v-if="assigned.length" role="status" class="row">
      <strong>分派给我 · {{ assigned.length }}</strong
      ><button class="secondary" v-for="c in assigned" :key="c.id" @click="focusPending(c)">
        #{{ c.number }} · v{{ c.version }}
      </button>
    </div>
    <p v-if="error" role="alert">{{ error }}</p>
    <p v-if="loading" role="status">读取仓库与分析记录…</p>
    <template v-else-if="repo">
      <section class="panel box stack" v-if="tab === 'list'">
        <div class="row">
          <input
            class="anx-input"
            v-model="filter"
            aria-label="搜索工单"
            placeholder="搜索编号、标题、作者、标签"
          />
          <button
            class="secondary"
            v-for="(label, k) in { open: '打开', closed: '已关闭', all: '全部' }"
            :key="k"
            :aria-pressed="state === k"
            @click="state = k"
          >
            {{ label }}
          </button>
        </div>
        <p v-if="!list.length">
          {{ issues.length ? '当前筛选没有匹配项。' : '本地暂无 Issue。请在同步管理核对上次同步状态。' }}
        </p>
        <button
          v-for="i in list"
          class="option"
          :key="i.number"
          :aria-pressed="i.number === ticket?.number"
          @click="show(i)"
        >
          <span
            ><b>#{{ i.number }} · {{ i.title }}</b
            ><small
              >{{ i.author }} · {{ i.state === 'open' ? '打开' : '已关闭' }} ·
              {{ i.labels.join(' / ') }}</small
            ></span
          >
          <span v-if="cases.find((c) => c.number === i.number && !c.stale)" class="end">{{
            cases.find((c) => c.number === i.number && !c.stale)?.priority
          }}</span>
        </button>
      </section>
      <template v-if="ticket && tab === 'list'">
        <section class="panel box stack">
          <h2>#{{ ticket.number }} · {{ ticket.title }}</h2>
          <small
            >{{ ticket.author }} · {{ new Date(ticket.updatedAt).toLocaleString() }} ·
            {{ ticket.labels.join(' / ') }}</small
          >
          <pre>{{ ticket.body || '暂无正文' }}</pre>
          <a
            :href="'https://github.com/' + repo.github?.fullName + '/issues/' + ticket.number"
            target="_blank"
            rel="noopener noreferrer"
            >打开原始 Issue ↗</a
          >
          <small
            >排查前请检查输入，默认取标题与正文前 800 个字符。敏感问题请先分流，不要发送给外部模型。</small
          >
        </section>
        <section v-if="similar.length" class="panel box stack">
          <h2>可能重复的 Issue</h2>
          <button
            type="button"
            class="option"
            v-for="hit in similar"
            :key="hit.other.number"
            @click="show(hit.other)"
          >
            <span
              >#{{ hit.other.number }} · {{ hit.other.title
              }}<small
                >相似度 {{ hit.score }}% · {{ hit.other.state === 'closed' ? '已关闭' : '打开' }} · 共有词
                {{ hit.common.slice(0, 4).join('、') }}</small
              ></span
            >
          </button>
        </section>
        <Investigate
          v-if="ticket.state === 'open' && snapshot?.stats"
          :key="ticket.number"
          :api="api + '/snapshots/' + snapshot.id"
          :ticket="ticket"
          :commit="snapshot.commit"
          :line="1"
          @open="open"
          @changed="loadCases"
          @error="fail"
        />
        <p v-else>分析需要打开的 Issue 及当前源码索引。</p>
      </template>
      <section v-if="tab === 'approval' || ticket" class="panel box stack">
        <h2>回复草稿与审批</h2>
        <small
          >最多展示 100
          份本人报告和分派给我的待审记录，待审优先。提交锁定本版内容，批准后仍需单独确认发布。</small
        >
        <p v-if="!displayed.length">暂无报告，完成两轮分析后会在这里生成草稿。</p>
        <div class="row">
          <button
            v-for="c in displayed"
            :key="c.id"
            class="secondary"
            :aria-pressed="chosen?.id === c.id"
            @click="pick(c)"
          >
            #{{ c.number }} · {{ kinds[c.kind] }} · {{ c.stale ? '已失效' : stages[c.status] }} · v{{
              c.version
            }}
          </button>
        </div>
        <template v-if="chosen">
          <b
            >#{{ chosen.number }} · {{ issues.find((x) => x.number === chosen?.number)?.title }} ·
            {{ stages[chosen.status] }}</b
          >
          <small
            >报告 {{ chosen.analysisId.slice(0, 8) }} ·
            {{ new Date(chosen.updatedAt).toLocaleString() }}</small
          >
          <div v-if="chosen.status === 'unknown'" class="stack">
            <p role="alert">
              {{
                actions[chosen.decisions[0]?.action ?? ''] || '结果未知'
              }}。请核对全部标签和评论，部分完成时请勿确认或重发。
            </p>
            <pre>{{ chosen.labels.join(' / ') }} · {{ chosen.reply || '无评论' }}</pre>
            <a
              :href="'https://github.com/' + repo.github?.fullName + '/issues/' + chosen.number"
              target="_blank"
              rel="noopener noreferrer"
              >前往 GitHub 核对 #{{ chosen.number }} ↗</a
            >
            <label
              >核查依据（等待至少 10 分钟后，仅记录本地结果）<textarea
                class="anx-textarea"
                v-model="note"
                maxlength="500"
              />
            </label>
            <button
              class="secondary"
              :disabled="busy || note.trim().length < 4"
              @click="act(chosen, 'verify')"
            >
              我已核实全部动作完成
            </button>
          </div>
          <p v-else-if="chosen.stale" role="alert">来源或代码快照已变化，请重新分析。</p>
          <p v-else-if="chosen.restricted" role="alert">安全问题已限制公开回复，请通过受限渠道处理。</p>
          <template v-else-if="['draft', 'rejected'].includes(chosen.status)">
            <div class="row">
              <button
                class="secondary"
                v-for="(name, key) in kinds"
                :key="key"
                :aria-pressed="chosen.kind === key"
                @click="chosen.kind = key"
              >
                {{ name }}
              </button>
            </div>
            <div class="row">
              <button
                class="secondary"
                v-for="value in priorities"
                :key="value"
                :aria-pressed="chosen.priority === value"
                @click="chosen.priority = value"
              >
                {{ value }}
              </button>
            </div>
            <div class="row">
              <label v-for="tag in labels" :key="tag"
                ><input type="checkbox" v-model="chosen.labels" :value="tag" /> {{ tag }}</label
              >
            </div>
            <label
              >公开回复草稿<textarea v-model="chosen.reply" class="anx-textarea" maxlength="1600" rows="4" />
            </label>
            <label
              >审批人<select v-model="reviewer" class="anx-input">
                <option value="">我自己</option>
                <option v-for="m in reviewers" :key="m.id" :value="m.id">{{ m.login }}</option>
              </select></label
            >
            <button
              class="anx-btn primary"
              :disabled="busy || chosen.kind === 'security'"
              @click="act(chosen, 'submit')"
            >
              提交审批
            </button>
          </template>
          <template v-else>
            <p>标签 · {{ chosen.labels.join(' / ') || '无' }} · {{ chosen.priority }}</p>
            <pre>{{ chosen.reply || '不发送评论' }}</pre>
            <template v-if="chosen.status === 'review'">
              <p v-if="chosen.reviewer">
                审批人 ·
                {{
                  reviewers.find((m) => m.id === chosen?.reviewer)?.login ?? '成员已不可用，请退回后重新分派'
                }}
              </p>
              <label>审批意见<textarea class="anx-textarea" rows="2" v-model="note" maxlength="500" /></label>
              <div class="row">
                <button
                  class="secondary"
                  :disabled="busy || note.trim().length < 4"
                  @click="act(chosen, 'reject')"
                >
                  退回修改</button
                ><button
                  class="anx-btn primary"
                  :disabled="busy || note.trim().length < 4"
                  v-if="chosen.assigned || !chosen.reviewer"
                  @click="act(chosen, 'approve')"
                >
                  批准本版
                </button>
              </div>
            </template>
            <button
              v-if="chosen.status === 'approved'"
              class="secondary"
              :disabled="!writes || busy"
              @click="publish(chosen)"
            >
              发布到 GitHub
            </button>
          </template>
          <details v-if="chosen.decisions.length">
            <summary>审批与执行历史</summary>
            <p v-for="d in chosen.decisions" :key="d.version">
              v{{ d.version }} · {{ actions[d.action] ?? d.action }} · {{ d.note }} ·
              {{ new Date(d.time).toLocaleString() }}
            </p>
          </details>
        </template>
      </section>
    </template>
    <p v-else>请先在 GitHub 接入页连接公开仓库并同步 Issue。</p>
  </div>
</template>
<style scoped>
.issue-hub {
  overflow-wrap: anywhere;
}
.row {
  flex-wrap: wrap;
}
.row input.anx-input {
  flex: 1;
  min-width: min(200px, 100%);
}
button,
pre {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  max-width: 100%;
}
pre {
  max-height: 360px;
  overflow: auto;
  font: inherit;
}
a,
summary,
[aria-pressed='true'] {
  color: var(--purple-text);
  border-color: currentColor;
}
small {
  display: block;
}
</style>
