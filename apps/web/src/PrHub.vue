<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type {
  Catalog,
  GithubPull,
  GithubPullDetail,
  PrPreview,
  PrReview,
  PrReviewReport,
  PullLink,
  Repository,
} from '@merowl/contracts'
import { request, RequestError } from './session'
import { choicesFor, type ModelList as Models } from './model-routing'
import SelectMenu from './design/vue/ui/SelectMenu.vue'
import SegmentedControl from './design/vue/ui/SegmentedControl.vue'
import PanelBlock from './design/vue/ui/PanelBlock.vue'
import Badge from './design/vue/ui/Badge.vue'
import AlertBox from './design/vue/ui/AlertBox.vue'
import EmptyState from './design/vue/ui/EmptyState.vue'
import Icon from './design/vue/ui/Icon.vue'

const props = defineProps<{ space: string }>()
const emit = defineEmits<{ error: [e: unknown] }>()

const repos = ref<Repository[]>([])
const repo = ref<Repository>()
const pulls = ref<GithubPull[]>([])
const detail = ref<GithubPullDetail>()
const models = ref<Models>({ items: [], endpoints: [], bindings: [] })
const modelId = ref('')
const issueChoice = ref('')
const focusText = ref('')
const filter = ref('')
const stateFilter = ref('open')
const selectedNumber = ref<number>()
const chosenReviewId = ref('')
const preview = ref<PrPreview>()
const loading = ref(true)
const busy = ref(false)
const error = ref('')
const notice = ref('')
let generation = 0
let detailSeq = 0
let syncTimer: number | undefined
let syncPolls = 0
let reviewTimer: number | undefined
let reviewPolls = 0

const base = 'workspaces/' + props.space + '/repositories'
const api = computed(() => base + '/' + (repo.value?.id ?? ''))
const repoOptions = computed(() =>
  repos.value.map((r) => ({ value: r.id, label: r.github?.fullName ?? r.mountKey })),
)
const stateOptions = [
  { value: 'open', label: '打开' },
  { value: 'closed', label: '已关闭' },
  { value: 'all', label: '全部' },
]
const stateLabels: Record<string, string> = { open: '打开', closed: '已关闭' }
const reviewStatus: Record<string, string> = {
  preview: '待确认',
  queued: '排队中',
  sending: '调用模型中',
  done: '已完成',
  failed: '失败',
  unknown: '结果未知',
}
const reviewTones: Record<string, string> = {
  preview: 'neutral',
  queued: 'warn',
  sending: 'warn',
  done: 'ok',
  failed: 'danger',
  unknown: 'danger',
}
const staleLabels: Record<string, string> = {
  PR_REMOVED: 'PR 记录已移除',
  PR_MERGED: 'PR 已合并',
  PR_CLOSED: 'PR 已关闭',
  HEAD_CHANGED: 'PR 有新提交',
  BASE_CHANGED: '目标分支基点已变化',
  MERGE_BASE_CHANGED: '共同祖先已变化',
  SNAPSHOT_CHANGED: '仓库索引快照已更新',
  LINK_CHANGED: '显式关联已变化',
  ISSUE_CHANGED: '关联 Issue 已更新',
}
const failureLabels: Record<string, string> = {
  OUTPUT_INCOMPLETE: '模型输出未完整结束，未采用本次报告。',
  PROVIDER_UNKNOWN: '调用结果未知，请先核账，切勿重复发送。',
  MODEL_CONFIG: '模型或凭证配置不可用。',
  CHECK_FAILED: '执行前校验失败。',
  PR_STALE: '审查前 PR、快照或证据已变化。',
  ISSUE_STALE: '关联 Issue 已变化，审查未执行。',
  INDEX_REQUIRED: '缺少可用的当前源码索引。',
  POLICY_DENIED: '权限或端点策略已变化。',
  EXPIRED: '预估或排队已超时。',
}
const recommendations: Record<string, string> = {
  approve: '建议合入',
  attention: '建议关注',
  changes: '建议修改',
  defer: '暂缓合入',
  unknown: '无法判断',
}
const recommendationTones: Record<string, string> = {
  approve: 'ok',
  attention: 'warn',
  changes: 'danger',
  defer: 'danger',
  unknown: 'neutral',
}
const risks: Record<string, string> = { high: '高', medium: '中', low: '低' }
const riskTones: Record<string, string> = { high: 'danger', medium: 'warn', low: 'neutral' }
const kinds: Record<string, string> = { diff: '改动', base: '目标分支', test: '测试', caller: '调用方' }
const statuses: Record<string, string> = {
  added: '新增',
  removed: '删除',
  modified: '修改',
  renamed: '重命名',
  copied: '复制',
  changed: '变更',
  unchanged: '未变',
}

const filtered = computed(() => {
  const query = filter.value.trim().toLowerCase()
  return pulls.value.filter((p) => {
    if (stateFilter.value === 'closed' && p.state !== 'closed') return false
    if (stateFilter.value === 'open' && !(p.state === 'open' && !p.merged)) return false
    if (!query) return true
    return [p.number, p.title, p.author, p.baseRef, p.headRef, ...p.links.map((l) => '#' + l.issueNumber)]
      .join(' ')
      .toLowerCase()
      .includes(query)
  })
})
const allowedModels = computed(() => choicesFor(models.value, api.value, 'pr'))
const modelOptions = computed(() =>
  allowedModels.value.map((m) => ({ value: m.id, label: m.model + ' · ' + endpointHost(m.endpoint) })),
)
const issueOptions = computed(() => {
  const links = detail.value?.links ?? []
  if (!links.length) return [{ value: '', label: '未关联 Issue（仅报告代码影响）' }]
  return [
    { value: '', label: '自动选择显式关联（优先 fixes）' },
    ...links.map((l) => ({
      value: String(l.issueNumber),
      label: '#' + l.issueNumber + ' · ' + (l.relation === 'fixes' ? 'fixes' : '关联'),
    })),
  ]
})
const reviewHistory = computed(() =>
  [...(detail.value?.reviews ?? [])]
    .filter((r) => r.version !== null)
    .sort((a, b) => (b.version ?? 0) - (a.version ?? 0)),
)
const chosenReview = computed<PrReview | undefined>(
  () => reviewHistory.value.find((r) => r.id === chosenReviewId.value) ?? detail.value?.latest ?? undefined,
)
const chosenReport = computed<PrReviewReport | null>(() => chosenReview.value?.report ?? null)
const canReview = computed(() => {
  const d = detail.value
  return !!d && d.state === 'open' && !d.merged && !!d.mergeBaseSha && !d.compareError
})
const blockedReason = computed(() => {
  const d = detail.value
  if (!d) return ''
  if (d.merged) return 'PR 已合并，仅记录合并事实，不能新建审查。'
  if (d.state !== 'open') return 'PR 已关闭，不能新建审查。'
  if (d.compareError === 'COMPARE_LIMIT')
    return '本次仅同步了最近开放的 PR 的共同祖先与补丁，请等待后续同步或使用较新的 PR。'
  if (d.compareError) return '共同祖先或改动拉取失败（' + d.compareError + '），请重新同步 PR。'
  if (!d.mergeBaseSha) return '尚未取得共同祖先，请重新同步 PR。'
  return ''
})
const activeReview = computed(() =>
  (detail.value?.reviews ?? []).some((r) => r.status === 'queued' || r.status === 'sending'),
)
const syncHint = computed(() =>
  repo.value?.github?.fullName ? '仓库 ' + repo.value.github.fullName : '',
)

watch(allowedModels, (list) => {
  if (!list.some((m) => m.id === modelId.value)) modelId.value = list[0]?.id ?? ''
})
watch(
  () => detail.value?.links,
  (links) => {
    if (issueChoice.value && links && !links.some((l) => String(l.issueNumber) === issueChoice.value))
      issueChoice.value = ''
  },
)

function endpointHost(value: string) {
  try {
    return new URL(value).host
  } catch {
    return value
  }
}
function shortSha(value: string | null | undefined) {
  return value ? value.slice(0, 8) : '未知'
}
function staleText(reasons: string[] | undefined) {
  return (reasons ?? []).map((r) => staleLabels[r] ?? r).join('、')
}
function failureText(code: string | null | undefined) {
  return code ? (failureLabels[code] ?? '失败原因：' + code) : ''
}
function pullStateLabel(p: { state: string; merged: boolean; draft: boolean }) {
  if (p.merged) return '已合并'
  return (stateLabels[p.state] ?? p.state) + (p.draft ? ' · 草稿' : '')
}
function linkLabel(l: PullLink) {
  return (l.relation === 'fixes' ? 'fixes ' : '关联 ') + '#' + l.issueNumber
}
function fail(e: unknown) {
  if (e instanceof RequestError) {
    if ([401, 403, 404].includes(e.status)) emit('error', e)
    const messages: Record<string, string> = {
      FORBIDDEN: '没有权限执行此操作。',
      NOT_FOUND: 'PR 或仓库不存在，请刷新。',
      COMPARE_UNAVAILABLE: '尚未取得目标分支共同祖先，请重新同步 PR。',
      PR_MERGED: 'PR 已合并，仅记录合并事实，不能新建审查。',
      PR_CLOSED: 'PR 已关闭，不能新建审查。',
      NO_EVIDENCE: '没有可审查的改动文件。',
      INDEX_REQUIRED: '需要先完成当前仓库的源码索引，才能对照目标分支审查。',
      ISSUE_NOT_LINKED: '所选 Issue 未在 PR 标题或正文中显式关联。',
      ISSUE_SYNC_REQUIRED: '关联的 Issue 尚未同步，请先同步 Issue。',
      ISSUE_STALE: '关联的 Issue 已变化或已关闭，请重新同步后重试。',
      POLICY_DENIED: '模型端点未被允许。',
      BUDGET_EXHAUSTED: '预算不足，无法排队。',
      ESTIMATE_STALE: '预估已过期或 PR 已更新，请重新预估。',
      REVIEW_IN_PROGRESS: '此 PR 已有待处理审查，请等待完成。',
      CONTEXT_LIMIT: '证据超出提示预算，无法生成预估。',
      IDEMPOTENCY_CONFLICT: '请求标识冲突，请重新操作。',
      MODEL_DISABLED: '所选模型已停用或凭证不可用。',
      BINDING_CHANGED: 'PR 审查模型路由已变化，请刷新后重试。',
      CREDENTIAL_CHANGED: '模型凭证已变化，请重新预估。',
      VALIDATION_FAILED: '输入不合法，请检查模型与参数。',
      VERSION_MISMATCH: '版本不匹配，请刷新。',
    }
    error.value = messages[e.code] ?? '状态可能已变化，请刷新核对。'
  } else error.value = '请求未完成，请核对服务状态。'
}
function clearTimers() {
  if (syncTimer !== undefined) {
    window.clearInterval(syncTimer)
    syncTimer = undefined
  }
  if (reviewTimer !== undefined) {
    window.clearInterval(reviewTimer)
    reviewTimer = undefined
  }
}
function stopSyncPolling() {
  if (syncTimer !== undefined) {
    window.clearInterval(syncTimer)
    syncTimer = undefined
  }
}
function stopReviewPolling() {
  if (reviewTimer !== undefined) {
    window.clearInterval(reviewTimer)
    reviewTimer = undefined
  }
}
async function loadModels(n: number) {
  try {
    const data = await request<Models>('workspaces/' + props.space + '/models')
    if (n === generation) models.value = data
  } catch (e) {
    if (n === generation) fail(e)
  }
}
async function openPull(number: number, reset: boolean, n = generation) {
  const path = api.value
  const seq = ++detailSeq
  selectedNumber.value = number
  if (reset) {
    preview.value = undefined
    focusText.value = ''
    issueChoice.value = ''
    chosenReviewId.value = ''
    error.value = ''
    notice.value = ''
    stopReviewPolling()
  }
  try {
    const data = await request<GithubPullDetail>(path + '/github/pulls/' + number)
    if (seq !== detailSeq || path !== api.value || n !== generation) return
    detail.value = data
    if (!data.reviews.some((r) => r.id === chosenReviewId.value && r.version !== null))
      chosenReviewId.value =
        data.latest?.id ?? data.reviews.find((r) => r.version !== null)?.id ?? ''
  } catch (e) {
    if (seq === detailSeq && path === api.value && n === generation) fail(e)
  }
}
async function loadPulls(n = generation) {
  const path = api.value
  try {
    const data = await request<{ items: GithubPull[] }>(path + '/github/pulls')
    if (n !== generation || path !== api.value) return
    pulls.value = data.items
    const target =
      pulls.value.find((p) => p.number === selectedNumber.value) ??
      pulls.value.find((p) => p.state === 'open' && !p.merged) ??
      pulls.value[0]
    if (target) await openPull(target.number, false, n)
    else {
      detail.value = undefined
      selectedNumber.value = undefined
      chosenReviewId.value = ''
      preview.value = undefined
    }
  } catch (e) {
    if (n === generation && path === api.value) fail(e)
  }
}
async function loadRepo(r?: Repository) {
  const n = ++generation
  clearTimers()
  detailSeq++
  loading.value = true
  error.value = ''
  notice.value = ''
  pulls.value = []
  detail.value = undefined
  preview.value = undefined
  selectedNumber.value = undefined
  chosenReviewId.value = ''
  issueChoice.value = ''
  focusText.value = ''
  try {
    const data = await request<Catalog>(base)
    if (n !== generation) return
    repos.value = data.items.filter((x) => x.github && x.status === 'active')
    repo.value = repos.value.find((x) => x.id === (r ?? repo.value)?.id) ?? repos.value[0]
    if (!repo.value) return
    await Promise.all([loadModels(n), loadPulls(n)])
  } catch (e) {
    if (n === generation) fail(e)
  } finally {
    if (n === generation) loading.value = false
  }
}
function pickRepo(id: string) {
  const target = repos.value.find((r) => r.id === id)
  if (target) void loadRepo(target)
}
function selectPull(number: number) {
  void openPull(number, true)
}
function refresh() {
  if (busy.value) return
  void loadRepo(repo.value)
}
async function sync(access: 'public' | 'installation') {
  if (busy.value || !repo.value) return
  busy.value = true
  error.value = ''
  notice.value = ''
  stopSyncPolling()
  try {
    await request(api.value + '/github/pulls/sync', 'POST', { access }, undefined, {
      'Idempotency-Key': crypto.randomUUID(),
    })
    notice.value =
      access === 'installation'
        ? '已提交 PR 同步（安装授权）。若 App 未授予 Pull requests: Read，同步任务会失败。'
        : '已提交 PR 同步（公开访问，受匿名额度限制）。'
    const n = generation
    syncPolls = 0
    syncTimer = window.setInterval(() => {
      syncPolls++
      void loadPulls(n)
      if (syncPolls >= 4) stopSyncPolling()
    }, 2200)
  } catch (e) {
    fail(e)
  } finally {
    busy.value = false
  }
}
async function estimate() {
  const d = detail.value
  if (!d || busy.value || !modelId.value) return
  busy.value = true
  error.value = ''
  notice.value = ''
  preview.value = undefined
  stopReviewPolling()
  try {
    const body: { modelId: string; issueNumber?: number; focus?: string } = { modelId: modelId.value }
    if (issueChoice.value) body.issueNumber = Number(issueChoice.value)
    if (focusText.value.trim()) body.focus = focusText.value.trim()
    const data = await request<PrPreview>(
      api.value + '/github/pulls/' + d.number + '/reviews/estimate',
      'POST',
      body,
    )
    if (detail.value?.number === d.number) preview.value = data
  } catch (e) {
    fail(e)
  } finally {
    busy.value = false
  }
}
function startReviewPolling() {
  stopReviewPolling()
  const n = generation
  const number = selectedNumber.value
  reviewPolls = 0
  if (number === undefined) return
  reviewTimer = window.setInterval(async () => {
    if (n !== generation || number !== selectedNumber.value) {
      stopReviewPolling()
      return
    }
    reviewPolls++
    if (reviewPolls > 45) {
      stopReviewPolling()
      notice.value = '审查仍在处理中，请稍后刷新查看结果。'
      return
    }
    try {
      const data = await request<GithubPullDetail>(api.value + '/github/pulls/' + number)
      if (n !== generation || number !== selectedNumber.value) return
      detail.value = data
      if (!data.reviews.some((r) => r.status === 'queued' || r.status === 'sending')) {
        stopReviewPolling()
        notice.value = '审查任务已结束，请查看报告。'
        void loadPulls(n)
      }
    } catch (e) {
      stopReviewPolling()
      fail(e)
    }
  }, 2000)
}
async function confirmReview() {
  const current = preview.value
  const d = detail.value
  if (!current || !d || busy.value) return
  busy.value = true
  error.value = ''
  notice.value = ''
  try {
    const review = await request<PrReview>(
      api.value + '/github/pulls/' + d.number + '/reviews/' + current.review.id + '/confirm',
      'POST',
      { confirmed: true },
      undefined,
      { 'Idempotency-Key': crypto.randomUUID() },
    )
    if (detail.value?.number === d.number) {
      preview.value = undefined
      chosenReviewId.value = review.id
      notice.value = '已确认并进入审查队列' + (review.version ? '（第 ' + review.version + ' 版）' : '') + '。'
      await openPull(d.number, false)
      startReviewPolling()
    }
  } catch (e) {
    fail(e)
  } finally {
    busy.value = false
  }
}
onMounted(() => void loadRepo())
onBeforeUnmount(() => {
  generation++
  detailSeq++
  clearTimers()
})
</script>

<template>
  <div class="anx-stack-4 pr-hub">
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
        <button
          type="button"
          class="anx-btn anx-btn--ghost anx-btn--sm"
          :disabled="!repo || busy"
          @click="sync('public')"
        >
          <Icon name="refresh" />同步 PR（公开）
        </button>
        <button
          type="button"
          class="anx-btn anx-btn--ghost anx-btn--sm"
          :disabled="!repo || busy"
          @click="sync('installation')"
        >
          <Icon name="shield" />同步 PR（安装授权）
        </button>
        <button
          type="button"
          class="anx-btn anx-btn--quiet anx-btn--sm"
          :disabled="loading || busy"
          @click="refresh"
        >
          <Icon name="refresh" />刷新
        </button>
      </div>
    </div>

    <AlertBox v-if="error" tone="danger" :text="error" />
    <AlertBox v-if="notice" tone="info" :text="notice" />
    <p v-if="loading" role="status" class="anx-t-muted">读取仓库与 PR 记录…</p>
    <EmptyState
      v-else-if="!repos.length"
      icon="globe"
      title="暂无已接入 GitHub 的仓库。"
      text="请先在 GitHub 接入中完成仓库连接与代码索引，再同步 PR。"
    />
    <template v-else-if="repo">
      <p class="anx-t-xs anx-t-muted">
        {{ syncHint }} · 平台写入保持关闭，PR 审查只生成本地报告，不会向 GitHub 发评论或批准合并。{{
          allowedModels.length ? '' : ' 尚未配置可用的 PR 审查模型。'
        }}
      </p>
      <div class="pr-layout">
        <section class="anx-panel pr-list-panel">
          <div class="anx-panel__body anx-stack-3">
            <input
              v-model="filter"
              class="anx-input"
              aria-label="搜索 PR"
              placeholder="搜索编号、标题、作者、分支或关联 Issue"
            />
            <SegmentedControl
              :model-value="stateFilter"
              :options="stateOptions"
              @update:model-value="stateFilter = $event"
            />
            <EmptyState
              v-if="!filtered.length"
              icon="list"
              :title="pulls.length ? '当前筛选没有匹配项。' : '本地暂无 PR 记录。'"
              :text="pulls.length ? undefined : '请使用同步 PR（公开或安装授权）拉取列表。'"
            />
            <div v-else class="anx-stack-2">
              <button
                v-for="p in filtered"
                :key="p.number"
                type="button"
                class="pull-item"
                :aria-pressed="p.number === selectedNumber"
                @click="selectPull(p.number)"
              >
                <span class="pull-main">
                  <b>#{{ p.number }} · {{ p.title }}</b>
                  <small class="anx-t-xs anx-t-muted">
                    {{ p.author || '未知作者' }} · {{ pullStateLabel(p) }} ·
                    {{ p.baseRef }} ← {{ p.headRef }}
                  </small>
                  <span v-if="p.links.length" class="anx-row-2 anx-wrap">
                    <span v-for="l in p.links" :key="l.issueNumber" class="anx-tag">{{ linkLabel(l) }}</span>
                  </span>
                  <small v-if="p.compareError" class="anx-t-xs pr-warn">
                    改动未完整同步：{{ p.compareError }}
                  </small>
                </span>
                <span v-if="p.latest" class="pull-badges">
                  <Badge
                    :text="'v' + (p.latest.version ?? '') + ' ' + (reviewStatus[p.latest.status] ?? p.latest.status)"
                    :tone="p.latest.stale ? 'danger' : (reviewTones[p.latest.status] ?? 'neutral')"
                  />
                  <small v-if="p.latest.report" class="anx-t-xs anx-t-muted">
                    {{ recommendations[p.latest.report.recommendation] ?? p.latest.report.recommendation }}
                  </small>
                </span>
              </button>
            </div>
          </div>
        </section>

        <div v-if="detail" class="anx-stack-4 pr-detail">
          <PanelBlock
            :title="'#' + detail.number + ' · ' + detail.title"
            :subtitle="
              (detail.author || '未知作者') +
              ' · ' +
              pullStateLabel(detail) +
              ' · ' +
              detail.baseRef +
              ' ← ' +
              detail.headRef +
              ' · 更新于 ' +
              new Date(detail.updatedAt).toLocaleString('zh-CN')
            "
          >
            <div class="anx-stack-3">
              <div class="anx-row-2 anx-wrap">
                <span class="anx-tag">base {{ shortSha(detail.baseSha) }}</span>
                <span class="anx-tag">head {{ shortSha(detail.headSha) }}</span>
                <span class="anx-tag">共同祖先 {{ shortSha(detail.mergeBaseSha) }}</span>
                <span class="anx-tag">改动文件 {{ detail.files.length }} / {{ detail.totalFiles }}</span>
                <Badge v-if="detail.filesTruncated" text="补丁已截断" tone="warn" />
                <Badge v-if="detail.merged" text="已合并 · 仅记录事实" tone="neutral" />
              </div>
              <div v-if="detail.links.length" class="anx-stack-2">
                <span class="anx-field__label">显式关联 Issue</span>
                <div class="anx-row-2 anx-wrap">
                  <span v-for="l in detail.links" :key="l.issueNumber" class="anx-tag">
                    {{ linkLabel(l) }} · 来源：{{ l.source === 'title' ? '标题' : '正文' }}
                  </span>
                </div>
              </div>
              <p v-else class="anx-t-xs anx-t-muted">
                未在标题或正文中发现显式关联 Issue；审查仅报告代码影响，不宣称修复特定问题。
              </p>
              <pre v-if="detail.body" class="anx-code anx-code--wrap pr-body">{{ detail.body }}</pre>
              <div class="anx-row-2 anx-wrap">
                <a
                  :href="'https://github.com/' + repo.github?.fullName + '/pull/' + detail.number"
                  target="_blank"
                  rel="noopener noreferrer"
                  class="anx-btn anx-btn--ghost anx-btn--sm"
                  >打开原始 PR <Icon name="external"
                /></a>
              </div>
            </div>
          </PanelBlock>

          <PanelBlock
            title="手动审查"
            subtitle="先预估输入、输出与预留金额，再确认排队；单次仅调用一个已允许的模型端点。"
          >
            <div class="anx-stack-4">
              <AlertBox v-if="blockedReason" tone="warn" :text="blockedReason" />
              <AlertBox
                v-if="detail.latest?.stale"
                tone="danger"
                :text="'上一版报告已失效：' + staleText(detail.latest.staleReasons) + '。请基于新提交重新审查。'"
              />
              <div class="pr-form-grid">
                <div class="anx-field">
                  <label class="anx-field__label">审查模型</label>
                  <SelectMenu
                    :model-value="modelId"
                    :options="modelOptions"
                    :disabled="busy || !canReview || !modelOptions.length"
                    aria-label="选择 PR 审查模型"
                    placeholder="选择模型"
                    @update:model-value="modelId = $event"
                  />
                </div>
                <div class="anx-field">
                  <label class="anx-field__label">关联 Issue</label>
                  <SelectMenu
                    :model-value="issueChoice"
                    :options="issueOptions"
                    :disabled="busy || !canReview"
                    aria-label="选择关联 Issue"
                    @update:model-value="issueChoice = $event"
                  />
                </div>
              </div>
              <div class="anx-field">
                <label class="anx-field__label" for="pr-focus">本次关注点（可选，最多 300 字）</label>
                <input
                  id="pr-focus"
                  v-model="focusText"
                  class="anx-input"
                  maxlength="300"
                  :disabled="busy || !canReview"
                  placeholder="例如：重点核对鉴权分支和异常路径"
                />
              </div>
              <p v-if="!modelOptions.length" class="anx-t-xs anx-t-muted">
                当前没有绑定到 PR 任务且端点已允许的模型，请到模型与用量配置路由与端点。
              </p>
              <div class="anx-form-actions">
                <button
                  type="button"
                  class="anx-btn anx-btn--primary"
                  :disabled="busy || !canReview || !modelId"
                  @click="estimate"
                >
                  <Icon name="search" />预估审查
                </button>
                <span class="anx-t-xs anx-t-muted">预估有效期 10 分钟；确认后才会预留预算并调用模型。</span>
              </div>

              <div v-if="preview" class="anx-panel preview-card">
                <div class="anx-panel__body anx-stack-3">
                  <div class="anx-row-2 anx-wrap">
                    <strong class="anx-t-strong">预估报价</strong>
                    <Badge text="待确认" tone="neutral" />
                    <span class="anx-t-xs anx-t-muted">
                      {{ preview.review.model }} · {{ endpointHost(preview.review.endpoint) }}
                    </span>
                  </div>
                  <div class="anx-row-2 anx-wrap">
                    <span class="anx-tag">预估输入 {{ preview.review.estimate }} tokens</span>
                    <span class="anx-tag">上限 {{ preview.review.ceiling }} tokens</span>
                    <span class="anx-tag">预留 ¥{{ preview.review.reserved }}</span>
                    <span class="anx-tag">输出上限 900 tokens</span>
                    <span class="anx-tag">
                      关联 Issue：{{ preview.review.issueNumber ? '#' + preview.review.issueNumber : '无' }}
                    </span>
                  </div>
                  <p class="anx-t-xs anx-t-muted">
                    快照 {{ shortSha(preview.context.snapshot.commit) }} · 纳入文件
                    {{ preview.context.changedFiles.length }} / {{ preview.context.totalFiles }} · 证据
                    {{ preview.evidence.length }} 条 · 过期时间
                    {{ new Date(preview.review.expires).toLocaleTimeString('zh-CN') }}
                  </p>
                  <details v-for="e in preview.evidence" :key="e.id" class="disclosure">
                    <summary>
                      {{ e.id }} · {{ kinds[e.kind] ?? e.kind }} · {{ e.path }}
                    </summary>
                    <pre class="anx-code anx-code--wrap evidence-code">{{ e.excerpt }}</pre>
                  </details>
                  <div class="anx-form-actions">
                    <button
                      type="button"
                      class="anx-btn anx-btn--primary"
                      :disabled="busy"
                      @click="confirmReview"
                    >
                      <Icon name="check" />确认并排队审查
                    </button>
                    <button
                      type="button"
                      class="anx-btn anx-btn--ghost"
                      :disabled="busy"
                      @click="preview = undefined"
                    >
                      取消
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </PanelBlock>

          <PanelBlock
            :title="'改动文件（' + detail.files.length + ' / ' + detail.totalFiles + '）'"
            subtitle="基于共同祖先与 PR 最新提交比较，补丁超过单文件上限或文件过多时会标记截断。"
            tight
          >
            <div class="anx-panel__body anx-stack-2">
              <p v-if="!detail.files.length" class="anx-t-muted">暂无改动文件记录，请重新同步 PR。</p>
              <details v-for="f in detail.files" :key="f.path" class="disclosure file-item">
                <summary>
                  <span class="file-summary">
                    <b>{{ f.path }}</b>
                    <span class="anx-t-xs anx-t-muted">
                      {{ statuses[f.status] ?? f.status }} · +{{ f.additions }} -{{ f.deletions }}
                      <template v-if="f.previousPath"> · 来自 {{ f.previousPath }}</template>
                    </span>
                    <Badge v-if="f.truncated" text="补丁截断" tone="warn" />
                  </span>
                </summary>
                <pre v-if="f.patch" class="anx-code anx-code--wrap diff-code">{{ f.patch }}</pre>
                <p v-else class="anx-t-xs anx-t-muted">无文本差异（二进制、重命名或过大补丁）。</p>
              </details>
            </div>
          </PanelBlock>

          <PanelBlock
            title="审查报告"
            subtitle="报告固定提交、快照与关联 Issue；PR 新增提交、目标基线、快照或 Issue 变化后旧报告标为失效。"
          >
            <div class="anx-stack-4">
              <p v-if="!reviewHistory.length" class="anx-t-muted">
                暂无审查报告，完成预估并确认后会在这里生成。
              </p>
              <div v-else class="anx-row-2 anx-wrap">
                <button
                  v-for="r in reviewHistory"
                  :key="r.id"
                  type="button"
                  class="anx-btn anx-btn--sm choice-btn"
                  :class="chosenReview?.id === r.id ? 'anx-btn--primary' : 'anx-btn--ghost'"
                  :aria-pressed="chosenReview?.id === r.id"
                  @click="chosenReviewId = r.id"
                >
                  v{{ r.version }} · {{ r.stale ? '已失效' : (reviewStatus[r.status] ?? r.status) }}
                </button>
              </div>
              <div v-if="chosenReview" class="anx-stack-4">
                <div class="anx-stack-2">
                  <div class="anx-row-2 anx-wrap">
                    <h3 class="anx-t-h3">PR #{{ chosenReview.pullNumber }} · 第 {{ chosenReview.version }} 版</h3>
                    <Badge
                      :text="reviewStatus[chosenReview.status] ?? chosenReview.status"
                      :tone="reviewTones[chosenReview.status] ?? 'neutral'"
                    />
                    <Badge
                      v-if="chosenReview.stale"
                      :text="'已失效：' + staleText(chosenReview.staleReasons)"
                      tone="danger"
                    />
                  </div>
                  <p class="anx-t-xs anx-t-muted">
                    {{ chosenReview.model }} · {{ endpointHost(chosenReview.endpoint) }} · 快照
                    {{ shortSha(chosenReview.snapshotCommit) }} · head {{ shortSha(chosenReview.headSha) }} ·
                    {{ new Date(chosenReview.createdAt).toLocaleString('zh-CN') }}
                    <template v-if="chosenReview.finishedAt">
                      · 完成于 {{ new Date(chosenReview.finishedAt).toLocaleString('zh-CN') }}
                    </template>
                  </p>
                  <p class="anx-t-xs anx-t-muted">
                    预估预留 ¥{{ chosenReview.reserved }}
                    <template v-if="chosenReview.cost !== null"> · 实际 ¥{{ chosenReview.cost }}</template>
                    <template v-if="chosenReview.inputTokens !== null || chosenReview.outputTokens !== null">
                      · {{ chosenReview.inputTokens ?? '未知' }} 输入 / {{ chosenReview.outputTokens ?? '未知' }} 输出
                    </template>
                  </p>
                </div>
                <AlertBox
                  v-if="chosenReview.stale"
                  tone="danger"
                  :text="'报告已失效：' + staleText(chosenReview.staleReasons) + '。请重新审查以更新报告。'"
                />
                <AlertBox
                  v-if="chosenReview.failure"
                  :tone="chosenReview.status === 'unknown' ? 'warn' : 'danger'"
                  :text="failureText(chosenReview.failure)"
                />
                <p
                  v-if="chosenReview.status === 'queued' || chosenReview.status === 'sending'"
                  role="status"
                  class="anx-t-muted"
                >
                  模型审查进行中，页面会自动刷新结果…
                </p>
                <template v-if="chosenReport">
                  <div class="anx-row-2 anx-wrap">
                    <Badge
                      :text="'审批建议：' + (recommendations[chosenReport.recommendation] ?? chosenReport.recommendation)"
                      :tone="recommendationTones[chosenReport.recommendation] ?? 'neutral'"
                    />
                    <Badge text="紧急程度：未知（缺少生产信息）" tone="neutral" />
                    <Badge
                      :text="chosenReport.testsExecuted === 'not_run' ? '未执行仓库测试' : chosenReport.testsExecuted"
                      tone="warn"
                    />
                    <Badge
                      v-if="chosenReport.source === 'fallback'"
                      text="模型输出不可用 · 确定性回退"
                      tone="warn"
                    />
                  </div>
                  <AlertBox
                    v-for="w in chosenReport.warnings"
                    :key="w"
                    tone="warn"
                    :text="w"
                  />
                  <div class="anx-stack-2">
                    <span class="anx-field__label">变更摘要</span>
                    <p class="pr-text">{{ chosenReport.summary }}</p>
                  </div>
                  <div class="anx-stack-2">
                    <span class="anx-field__label">影响范围</span>
                    <p class="pr-text">{{ chosenReport.impact }}</p>
                  </div>
                  <div v-if="chosenReport.issue" class="anx-stack-2">
                    <span class="anx-field__label">
                      关联 Issue #{{ chosenReport.issue.number }} · {{ chosenReport.issue.title }}
                    </span>
                    <p class="pr-text">{{ chosenReport.issueAlignment || '模型未给出需求核对说明。' }}</p>
                    <ul v-if="chosenReport.requirements.length" class="pr-list">
                      <li v-for="item in chosenReport.requirements" :key="item">{{ item }}</li>
                    </ul>
                  </div>
                  <div v-else class="anx-stack-2">
                    <span class="anx-field__label">关联 Issue</span>
                    <p class="anx-t-muted">未显式关联 Issue，本报告仅说明代码影响，不宣称修复特定问题。</p>
                  </div>
                  <div class="anx-stack-2">
                    <span class="anx-field__label">审查发现（{{ chosenReport.findings.length }}）</span>
                    <p v-if="!chosenReport.findings.length" class="anx-t-muted">模型未列出具有明确代码证据的问题。</p>
                    <article v-for="(f, i) in chosenReport.findings" :key="i" class="finding-card">
                      <div class="anx-row-2 anx-wrap">
                        <Badge :text="'风险：' + (risks[f.risk] ?? f.risk)" :tone="riskTones[f.risk] ?? 'neutral'" />
                        <strong class="anx-t-strong">{{ f.title }}</strong>
                        <code class="finding-path"
                          >{{ f.path }}{{ f.line !== null ? ':' + f.line : '' }}</code
                        >
                      </div>
                      <p class="pr-text">{{ f.detail }}</p>
                      <p class="pr-text"><b>建议：</b>{{ f.suggestion }}</p>
                      <pre class="anx-code anx-code--wrap finding-excerpt">{{ f.excerpt }}</pre>
                    </article>
                  </div>
                  <div class="pr-report-grid">
                    <div class="anx-stack-2">
                      <span class="anx-field__label">变更中的测试文件</span>
                      <ul v-if="chosenReport.testsChanged.length" class="pr-list">
                        <li v-for="p in chosenReport.testsChanged" :key="p">{{ p }}</li>
                      </ul>
                      <p v-else class="anx-t-muted">改动中未包含测试文件。</p>
                    </div>
                    <div class="anx-stack-2">
                      <span class="anx-field__label">测试执行状态</span>
                      <p class="anx-t-muted">
                        本次未运行仓库测试；仅阅读了改动与测试代码，不能视为测试通过。
                      </p>
                    </div>
                    <div class="anx-stack-2">
                      <span class="anx-field__label">未覆盖场景</span>
                      <ul v-if="chosenReport.testGaps.length" class="pr-list">
                        <li v-for="item in chosenReport.testGaps" :key="item">{{ item }}</li>
                      </ul>
                      <p v-else class="anx-t-muted">模型未列出。</p>
                    </div>
                    <div class="anx-stack-2">
                      <span class="anx-field__label">合入风险</span>
                      <ul v-if="chosenReport.risks.length" class="pr-list">
                        <li v-for="item in chosenReport.risks" :key="item">{{ item }}</li>
                      </ul>
                      <p v-else class="anx-t-muted">模型未列出。</p>
                    </div>
                    <div class="anx-stack-2">
                      <span class="anx-field__label">缺失信息</span>
                      <ul v-if="chosenReport.missing.length" class="pr-list">
                        <li v-for="item in chosenReport.missing" :key="item">{{ item }}</li>
                      </ul>
                      <p v-else class="anx-t-muted">未列出。</p>
                    </div>
                    <div class="anx-stack-2">
                      <span class="anx-field__label">审查范围</span>
                      <p class="anx-t-muted">
                        已审查 {{ chosenReport.filesReviewed }} / {{ chosenReport.totalFiles }} 个改动文件 · 快照
                        {{ shortSha(chosenReport.snapshotCommit) }}
                      </p>
                    </div>
                  </div>
                  <p class="anx-t-xs anx-t-muted">
                    本报告为本地审批建议，不替代维护者批准，不执行合并或平台写入。
                  </p>
                </template>
              </div>
            </div>
          </PanelBlock>
        </div>
        <EmptyState
          v-else-if="!loading"
          icon="list"
          title="选择或同步一个 PR。"
          text="同步后可查看改动、显式关联 Issue，并手动预估和发起审查。"
        />
      </div>
    </template>
  </div>
</template>

<style scoped>
.repo-select {
  flex: 0 1 340px;
  min-width: min(220px, 100%);
  max-width: 100%;
}
.pr-layout {
  display: grid;
  grid-template-columns: minmax(260px, 360px) minmax(0, 1fr);
  gap: 16px;
  align-items: start;
}
.pr-list-panel {
  position: sticky;
  top: 12px;
}
.pull-item {
  width: 100%;
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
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
.pull-item:hover {
  background: var(--paper);
  border-color: var(--hairline-hover);
}
.pull-item[aria-pressed='true'] {
  border-color: var(--ink);
  background: var(--paper);
}
.pull-main {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}
.pull-main b {
  font-size: 14px;
  font-weight: 600;
  overflow-wrap: anywhere;
}
.pull-badges {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 4px;
  flex: none;
}
.pr-warn {
  color: var(--danger, #9a6700);
}
.pr-detail {
  min-width: 0;
}
.pr-form-grid,
.pr-report-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px 16px;
}
.pr-report-grid {
  align-items: start;
}
.preview-card {
  border-style: dashed;
}
.pr-body,
.evidence-code,
.diff-code,
.finding-excerpt {
  max-height: 320px;
  overflow: auto;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.diff-code {
  margin-top: 8px;
}
.pr-text {
  margin: 0;
  overflow-wrap: anywhere;
}
.pr-list {
  margin: 0;
  padding-left: 1.2em;
  display: grid;
  gap: 4px;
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
.file-summary {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
.file-item {
  padding: 10px 12px;
  border: 1px solid var(--border);
  border-radius: var(--r);
  background: var(--surface);
}
.finding-card {
  display: grid;
  gap: 6px;
  padding: 12px 14px;
  border: 1px solid var(--border);
  border-radius: var(--r);
  background: var(--surface);
}
.finding-path {
  font-size: 12px;
  color: var(--muted-text);
  overflow-wrap: anywhere;
}
@media (max-width: 900px) {
  .pr-layout {
    grid-template-columns: minmax(0, 1fr);
  }
  .pr-list-panel {
    position: static;
  }
}
@media (max-width: 640px) {
  .pr-form-grid,
  .pr-report-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
