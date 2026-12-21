<script setup lang="ts">
import { computed, ref, onMounted, onBeforeUnmount } from 'vue'
import type { Catalog, GithubIssue, IndexHistory, IssueCase, Repository } from '@merowl/contracts'
import { request, RequestError } from './session'
import { locationHash } from './code-view'
import Investigate from './Investigate.vue'
import SelectMenu from './design/vue/ui/SelectMenu.vue'
import TabBar from './design/vue/ui/TabBar.vue'
import SegmentedControl from './design/vue/ui/SegmentedControl.vue'
import PanelBlock from './design/vue/ui/PanelBlock.vue'
import Badge from './design/vue/ui/Badge.vue'
import AlertBox from './design/vue/ui/AlertBox.vue'
import EmptyState from './design/vue/ui/EmptyState.vue'
import Icon from './design/vue/ui/Icon.vue'
import { confirmDialog } from './design/vue/overlay/manager'
import { similarIssues } from './related-issues'
const props = defineProps<{ space: string }>()
const emit = defineEmits<{ error: [e: unknown]; open: [hash: string]; github: [] }>()
const reviewers = ref<{ id: string; login: string }[]>([])
const reviewer = ref('')
const reviewerOptions = computed(() => [
  { value: '', label: '我自己' },
  ...reviewers.value.map((m) => ({ value: m.id, label: m.login })),
])
const similar = computed(() => (ticket.value ? similarIssues(ticket.value, issues.value) : []))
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
const repoOptions = computed(() => repos.value.map((r) => ({ value: r.id, label: r.github?.fullName ?? r.mountKey })))
const stateOptions = [
  { value: 'open', label: '打开' },
  { value: 'closed', label: '已关闭' },
  { value: 'all', label: '全部' },
]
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
const pending = computed(() => cases.value.filter((c) => !c.stale && c.status === 'review'))
const assigned = computed(() => cases.value.filter((c) => c.assigned && c.status === 'review' && !c.stale))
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
const kinds: Record<string, string> = {
  bug: '缺陷',
  feature: '需求',
  question: '咨询',
  docs: '文档',
  security: '安全',
  other: '其他',
}
function setChosenKind(value: string) {
  const c = chosen.value
  if (!c || !(value in kinds)) return
  c.kind = value as IssueCase['kind']
}
const stages: Record<string, string> = {
  draft: '待整理',
  review: '待审批',
  approved: '已批准',
  rejected: '已退回',
  publishing: '待发布',
  published: '已发布',
  unknown: '需核查远端',
}
const stageTones: Record<string, string> = {
  draft: 'neutral',
  review: 'warn',
  approved: 'ok',
  rejected: 'danger',
  publishing: 'warn',
  published: 'ok',
  unknown: 'danger',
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
function pickRepo(id: string) {
  const target = repos.value.find((r) => r.id === id)
  if (target) void load(target)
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
    tone: 'danger',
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
  <div class="anx-stack-4 issue-hub">
    <div class="anx-row-3 anx-wrap">
      <div v-if="repos.length" class="repo-select">
        <SelectMenu
          :model-value="repo?.id || ''"
          :options="repoOptions"
          :disabled="loading || busy"
          aria-label="选择仓库"
          placeholder="选择仓库"
          @update:model-value="pickRepo"
        />
      </div>
      <div class="anx-push anx-row-2 anx-wrap">
        <button type="button" class="anx-btn anx-btn--quiet anx-btn--sm" @click="emit('github')">
          <Icon name="globe" />同步管理
        </button>
        <button
          type="button"
          class="anx-btn anx-btn--ghost anx-btn--sm"
          :disabled="loading || busy"
          @click="load()"
        >
          <Icon name="refresh" />刷新
        </button>
      </div>
    </div>

    <div class="tabs-row">
      <TabBar :active="tab" class="issue-tabs">
        <button
          type="button"
          role="tab"
          class="anx-tab"
          :aria-selected="tab === 'list'"
          @click="tab = 'list'"
        >
          Issue 列表 <span class="anx-tab__count">{{ issues.length }}</span>
        </button>
        <button
          type="button"
          role="tab"
          class="anx-tab"
          :aria-selected="tab === 'approval'"
          @click="tab = 'approval'"
        >
          审批与记录 <span class="anx-tab__count">{{ pending.length }} 待审</span>
        </button>
      </TabBar>
      <span class="anx-t-xs anx-t-muted">
        {{ writes ? '发布仍需核验安装与机器人权限' : '平台写入已关闭' }}
      </span>
    </div>

    <section v-if="followUp.length" role="status" class="anx-panel">
      <div class="anx-panel__body anx-stack-2">
        <strong class="anx-t-strong">待处理 · {{ followUp.length }}</strong>
        <div class="anx-row-2 anx-wrap">
          <button
            v-for="c in followUp.slice(0, 5)"
            :key="c.id"
            type="button"
            class="anx-btn anx-btn--ghost anx-btn--sm"
            @click="focusPending(c)"
          >
            #{{ c.number }} ·
            {{ c.decisions[0]?.action === 'blocked' ? '发布受阻' : stages[c.status] }} · v{{
              c.version
            }}
          </button>
        </div>
      </div>
    </section>
    <section v-if="assigned.length" role="status" class="anx-panel">
      <div class="anx-panel__body anx-stack-2">
        <strong class="anx-t-strong">分派给我 · {{ assigned.length }}</strong>
        <div class="anx-row-2 anx-wrap">
          <button
            v-for="c in assigned"
            :key="c.id"
            type="button"
            class="anx-btn anx-btn--ghost anx-btn--sm"
            @click="focusPending(c)"
          >
            #{{ c.number }} · v{{ c.version }}
          </button>
        </div>
      </div>
    </section>

    <AlertBox v-if="error" tone="danger" :text="error" />
    <p v-if="loading" role="status" class="anx-t-muted">读取仓库与分析记录…</p>
    <template v-else-if="repo">
      <section class="anx-panel" v-if="tab === 'list'">
        <div class="anx-panel__body anx-stack-4">
          <div class="anx-row-3 anx-wrap">
            <input
              class="anx-input search-input"
              v-model="filter"
              aria-label="搜索工单"
              placeholder="搜索编号、标题、作者、标签"
            />
            <SegmentedControl :model-value="state" :options="stateOptions" @update:model-value="state = $event" />
          </div>
          <EmptyState
            v-if="!list.length"
            icon="list"
            :title="issues.length ? '当前筛选没有匹配项。' : '本地暂无 Issue。'"
            :text="issues.length ? undefined : '请在同步管理核对上次同步状态。'"
          />
          <div v-else class="anx-stack-2">
            <button
              v-for="i in list"
              type="button"
              class="issue-item"
              :key="i.number"
              :aria-pressed="i.number === ticket?.number"
              @click="show(i)"
            >
              <span class="issue-main">
                <b>#{{ i.number }} · {{ i.title }}</b>
                <small class="anx-t-xs anx-t-muted"
                  >{{ i.author }} · {{ i.state === 'open' ? '打开' : '已关闭' }} ·
                  {{ i.labels.join(' / ') }}</small
                >
              </span>
              <span
                v-if="cases.find((c) => c.number === i.number && !c.stale)"
                class="anx-badge anx-badge--neutral"
                >{{ cases.find((c) => c.number === i.number && !c.stale)?.priority }}</span
              >
            </button>
          </div>
        </div>
      </section>

      <template v-if="ticket && tab === 'list'">
        <PanelBlock
          :title="'#' + ticket.number + ' · ' + ticket.title"
          :subtitle="
            ticket.author +
            ' · ' +
            new Date(ticket.updatedAt).toLocaleString() +
            ' · ' +
            ticket.labels.join(' / ')
          "
        >
          <div class="anx-stack-4">
            <pre class="anx-code anx-code--wrap ticket-body">{{ ticket.body || '暂无正文' }}</pre>
            <div class="anx-row-2 anx-wrap">
              <a
                :href="'https://github.com/' + repo.github?.fullName + '/issues/' + ticket.number"
                target="_blank"
                rel="noopener noreferrer"
                class="anx-btn anx-btn--ghost anx-btn--sm"
                >打开原始 Issue <Icon name="external"
              /></a>
            </div>
            <p class="anx-t-xs anx-t-muted">
              排查前请检查输入，默认取标题与正文前 800 个字符。敏感问题请先分流，不要发送给外部模型。
            </p>
          </div>
        </PanelBlock>
        <PanelBlock v-if="similar.length" title="可能重复的 Issue">
          <div class="anx-stack-2">
            <button
              v-for="hit in similar"
              :key="hit.other.number"
              type="button"
              class="issue-item"
              @click="show(hit.other)"
            >
              <span class="issue-main">
                <b>#{{ hit.other.number }} · {{ hit.other.title }}</b>
                <small class="anx-t-xs anx-t-muted">
                  相似度 {{ hit.score }}% · {{ hit.other.state === 'closed' ? '已关闭' : '打开' }} ·
                  共有词 {{ hit.common.slice(0, 4).join('、') }}
                </small>
              </span>
            </button>
          </div>
        </PanelBlock>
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
        <AlertBox v-else tone="info" text="分析需要打开的 Issue 及当前源码索引。" />
      </template>

      <PanelBlock
        v-if="tab === 'approval' || ticket"
        title="回复草稿与审批"
        subtitle="最多展示 100 份本人报告和分派给我的待审记录，待审优先。提交锁定本版内容，批准后仍需单独确认发布。"
      >
        <div class="anx-stack-4">
          <p v-if="!displayed.length" class="anx-t-muted">暂无报告，完成两轮分析后会在这里生成草稿。</p>
          <div class="anx-row-2 anx-wrap" v-if="displayed.length">
            <button
              v-for="c in displayed"
              :key="c.id"
              type="button"
              class="anx-btn anx-btn--sm choice-btn"
              :class="chosen?.id === c.id ? 'anx-btn--primary' : 'anx-btn--ghost'"
              :aria-pressed="chosen?.id === c.id"
              @click="pick(c)"
            >
              #{{ c.number }} · {{ kinds[c.kind] }} · {{ c.stale ? '已失效' : stages[c.status] }} · v{{
                c.version
              }}
            </button>
          </div>
          <div v-if="chosen" class="anx-stack-4">
            <div class="anx-stack-2">
              <div class="anx-row-2 anx-wrap">
                <h3 class="anx-t-h3">
                  #{{ chosen.number }} · {{ issues.find((x) => x.number === chosen?.number)?.title }}
                </h3>
                <Badge v-if="chosen.stale" text="已失效" tone="danger" />
                <Badge v-else :text="stages[chosen.status] || chosen.status" :tone="stageTones[chosen.status] || 'neutral'" />
              </div>
              <p class="anx-t-xs anx-t-muted">
                报告 {{ chosen.analysisId.slice(0, 8) }} · {{ new Date(chosen.updatedAt).toLocaleString() }}
              </p>
            </div>

            <AlertBox v-if="chosen.stale" tone="danger" text="来源或代码快照已变化，请重新分析。" />
            <AlertBox
              v-else-if="chosen.restricted"
              tone="danger"
              text="安全问题已限制公开回复，请通过受限渠道处理。"
            />
            <div v-else-if="chosen.status === 'unknown'" class="anx-stack-3">
              <AlertBox
                tone="warn"
                :text="
                  (actions[chosen.decisions[0]?.action ?? ''] || '结果未知') +
                  '。请核对全部标签和评论，部分完成时请勿确认或重发。'
                "
              />
              <pre class="anx-code anx-code--wrap reply-code"
                >{{ chosen.labels.join(' / ') }} · {{ chosen.reply || '无评论' }}</pre
              >
              <div class="anx-row-2 anx-wrap">
                <a
                  :href="'https://github.com/' + repo.github?.fullName + '/issues/' + chosen.number"
                  target="_blank"
                  rel="noopener noreferrer"
                  class="anx-btn anx-btn--ghost anx-btn--sm"
                  >前往 GitHub 核对 #{{ chosen.number }} <Icon name="external"
                /></a>
              </div>
              <div class="anx-field">
                <label class="anx-field__label" for="issue-verify-note"
                  >核查依据（等待至少 10 分钟后，仅记录本地结果）</label
                >
                <textarea
                  id="issue-verify-note"
                  class="anx-textarea"
                  v-model="note"
                  maxlength="500"
                ></textarea>
              </div>
              <div class="anx-form-actions">
                <button
                  type="button"
                  class="anx-btn anx-btn--primary"
                  :disabled="busy || note.trim().length < 4"
                  @click="act(chosen, 'verify')"
                >
                  我已核实全部动作完成
                </button>
              </div>
            </div>
            <template v-else-if="['draft', 'rejected'].includes(chosen.status)">
              <div class="anx-stack-2">
                <span class="anx-field__label">类型</span>
                <div class="anx-row-2 anx-wrap">
                  <button
                    type="button"
                    class="anx-btn anx-btn--sm"
                    v-for="(name, key) in kinds"
                    :key="key"
                    :class="chosen.kind === key ? 'anx-btn--primary' : 'anx-btn--ghost'"
                    :aria-pressed="chosen.kind === key"
                    @click="setChosenKind(key)"
                  >
                    {{ name }}
                  </button>
                </div>
              </div>
              <div class="anx-stack-2">
                <span class="anx-field__label">优先级</span>
                <div class="anx-row-2 anx-wrap">
                  <button
                    type="button"
                    class="anx-btn anx-btn--sm"
                    v-for="value in priorities"
                    :key="value"
                    :class="chosen.priority === value ? 'anx-btn--primary' : 'anx-btn--ghost'"
                    :aria-pressed="chosen.priority === value"
                    @click="chosen.priority = value"
                  >
                    {{ value }}
                  </button>
                </div>
              </div>
              <div class="anx-stack-2">
                <span class="anx-field__label">标签</span>
                <div class="anx-row-2 anx-wrap">
                  <label v-for="tag in labels" :key="tag" class="anx-checkline">
                    <input type="checkbox" v-model="chosen.labels" :value="tag" />
                    <span class="anx-checkline__text">{{ tag }}</span>
                  </label>
                </div>
              </div>
              <div class="anx-field">
                <label class="anx-field__label" for="issue-reply">公开回复草稿</label>
                <textarea
                  id="issue-reply"
                  v-model="chosen.reply"
                  class="anx-textarea"
                  maxlength="1600"
                  rows="4"
                ></textarea>
              </div>
              <div class="anx-field">
                <span class="anx-field__label">审批人</span>
                <SelectMenu
                  :model-value="reviewer"
                  :options="reviewerOptions"
                  aria-label="审批人"
                  placeholder="我自己"
                  @update:model-value="reviewer = $event"
                />
              </div>
              <div class="anx-form-actions">
                <button
                  type="button"
                  class="anx-btn anx-btn--primary"
                  :disabled="busy || chosen.kind === 'security'"
                  @click="act(chosen, 'submit')"
                >
                  提交审批
                </button>
              </div>
            </template>
            <template v-else>
              <p class="anx-t-sm">标签 · {{ chosen.labels.join(' / ') || '无' }} · {{ chosen.priority }}</p>
              <pre class="anx-code anx-code--wrap reply-code">{{ chosen.reply || '不发送评论' }}</pre>
              <template v-if="chosen.status === 'review'">
                <p v-if="chosen.reviewer" class="anx-t-sm">
                  审批人 ·
                  {{
                    reviewers.find((m) => m.id === chosen?.reviewer)?.login ??
                    '成员已不可用，请退回后重新分派'
                  }}
                </p>
                <div class="anx-field">
                  <label class="anx-field__label" for="issue-review-note">审批意见</label>
                  <textarea
                    id="issue-review-note"
                    class="anx-textarea"
                    rows="2"
                    v-model="note"
                    maxlength="500"
                  ></textarea>
                </div>
                <div class="anx-form-actions anx-wrap">
                  <button
                    type="button"
                    class="anx-btn anx-btn--danger-quiet"
                    :disabled="busy || note.trim().length < 4"
                    @click="act(chosen, 'reject')"
                  >
                    退回修改
                  </button>
                  <button
                    type="button"
                    class="anx-btn anx-btn--primary"
                    :disabled="busy || note.trim().length < 4"
                    v-if="chosen.assigned || !chosen.reviewer"
                    @click="act(chosen, 'approve')"
                  >
                    批准本版
                  </button>
                </div>
              </template>
              <div v-if="chosen.status === 'approved'">
                <button
                  type="button"
                  class="anx-btn anx-btn--ghost"
                  :disabled="!writes || busy"
                  @click="publish(chosen)"
                >
                  发布到 GitHub
                </button>
              </div>
            </template>
            <details v-if="chosen.decisions.length" class="disclosure">
              <summary>审批与执行历史</summary>
              <div class="anx-stack-2 disclosure-body">
                <p v-for="d in chosen.decisions" :key="d.version" class="anx-t-sm">
                  v{{ d.version }} · {{ actions[d.action] ?? d.action }} · {{ d.note }} ·
                  {{ new Date(d.time).toLocaleString() }}
                </p>
              </div>
            </details>
          </div>
        </div>
      </PanelBlock>
    </template>
    <div v-else class="anx-panel">
      <EmptyState
        icon="globe"
        title="请先在 GitHub 接入页连接公开仓库并同步 Issue。"
      />
    </div>
  </div>
</template>
<style scoped>
.issue-hub {
  overflow-wrap: anywhere;
}
.repo-select {
  flex: 0 1 340px;
  min-width: min(220px, 100%);
  max-width: 100%;
}
.tabs-row {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}
.issue-tabs {
  flex: 1;
  min-width: 220px;
}
.search-input {
  flex: 1;
  min-width: min(220px, 100%);
  width: auto;
}
.issue-item {
  width: 100%;
  display: flex;
  align-items: flex-start;
  gap: 12px;
  padding: 12px 14px;
  border: 1px solid var(--border);
  border-radius: var(--r);
  background: var(--surface);
  color: var(--ink);
  text-align: left;
  cursor: pointer;
  transition:
    background-color var(--t) var(--ease),
    border-color var(--t) var(--ease);
}
.issue-item:hover {
  background: var(--paper);
  border-color: var(--hairline-hover);
}
.issue-item[aria-pressed='true'] {
  border-color: var(--ink);
  background: var(--paper);
}
.issue-main {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.issue-main b {
  font-size: 14px;
  font-weight: 600;
}
.ticket-body,
.reply-code {
  max-height: 360px;
  overflow: auto;
}
.choice-btn {
  max-width: 100%;
  height: auto;
  min-height: 32px;
  padding-block: 6px;
  white-space: normal;
  text-align: left;
  overflow-wrap: anywhere;
}
.disclosure > summary {
  cursor: pointer;
  font-size: 13px;
  font-weight: 600;
}
.disclosure-body {
  margin-top: 8px;
}
</style>
