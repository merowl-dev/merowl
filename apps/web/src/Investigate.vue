<script setup lang="ts">
import { botChoice } from './bot-choice'
import { choicesFor, type ModelList } from './model-routing'
import { computed, ref, watch, onMounted, onBeforeUnmount } from 'vue'
import type {
  GithubIssue,
  CodeBody,
  Endpoint,
  Investigation,
  Model,
  Review,
  Round,
  RunItem,
} from '@merowl/contracts'
import { request, RequestError } from './session'
import Icon from './design/vue/ui/Icon.vue'
import PanelBlock from './design/vue/ui/PanelBlock.vue'
import Badge from './design/vue/ui/Badge.vue'
import AlertBox from './design/vue/ui/AlertBox.vue'
import EmptyState from './design/vue/ui/EmptyState.vue'
import TablePager from './design/vue/ui/TablePager.vue'
import { toast } from './design/vue/overlay/toast'
const props = defineProps<{
  api: string
  ticket?: GithubIssue
  file?: CodeBody
  line: number
  commit: string
}>()
const emit = defineEmits<{
  open: [file: string, line: number, end: number]
  error: [e: unknown]
  changed: []
}>()
const base = props.api + '/analyses'
const models = ref<Model[]>([]),
  endpoints = ref<Endpoint[]>([]),
  selected = ref(''),
  history = ref<RunItem[]>([])
const useKnowledge = ref(true)
const issue = ref(
    props.ticket
      ? ('#' + props.ticket.number + ' ' + props.ticket.title + '\n' + props.ticket.body).slice(0, 800)
      : '',
  ),
  include = ref(!!props.file?.content),
  auto = ref(true),
  active = ref<Investigation>(),
  error = ref(''),
  busy = ref(false)
const historyPageSize = 6
const historyPage = ref(1)
const pagedHistory = computed(() => {
  const pages = Math.max(1, Math.ceil(history.value.length / historyPageSize))
  const page = Math.min(Math.max(1, historyPage.value), pages)
  const start = (page - 1) * historyPageSize
  return history.value.slice(start, start + historyPageSize)
})
function setHistoryPage(page: number) {
  const pages = Math.max(1, Math.ceil(history.value.length / historyPageSize))
  historyPage.value = Math.min(Math.max(1, page), pages)
}
watch(
  () => props.api,
  () => {
    historyPage.value = 1
  },
)
const model = computed(() => models.value.find((m) => m.id === selected.value))
const local = computed(() => endpoints.value.some((e) => e.local && e.url === model.value?.endpoint))
const round = computed(() => active.value?.rounds.at(-1))
const report = computed(() => round.value?.result)
const version = computed(() => 1 + (active.value?.reviews.length ?? 0))
const latest = computed(() => active.value?.reviews.at(-1))
const pending = computed(() => round.value?.status === 'sending' || round.value?.status === 'queued')
const propose = ref(false)
const rating = ref<Review['rating']>(),
  note = ref('')
const labels = { correct: '准确', partial: '部分正确', incorrect: '有误', confirmed: '确认根因' }
const states = {
  preview: '等待确认',
  queued: '排队中',
  sending: '模型分析中',
  done: '已完成',
  unknown: '待核账',
  failed: '未完成',
}
const stateTones: Record<string, string> = {
  preview: 'warn',
  queued: 'neutral',
  sending: 'brand',
  done: 'ok',
  unknown: 'warn',
  failed: 'danger',
}
const problem: Record<string, string> = {
  ESTIMATE_STALE: '报价已过期或已提交，请从历史记录重新打开。',
  VERSION_MISMATCH: '知识或反馈已更新，请刷新并重新预览。',
  BUDGET_EXHAUSTED: '该轮预算不足，未发出请求。请先调整模型预算。',
  ISSUE_STALE: 'Issue 或快照已更新，请刷新后重新分析。',
  BOT_CHANGED: '机器人配置已失效，请刷新后重新预览。',
  BOT_DENIED: '当前机器人无此任务、资料或模型权限。',
  CONTEXT_LIMIT: '机器人提示和材料过长，请缩短后重新预览。',
  REVIEW_MODEL_DENIED: '复核模型须为不同的本地零费率模型且无需凭证。',
  BINDING_CHANGED: '仓库任务绑定已变化，请刷新后重新选择模型。',
  CREDENTIAL_CHANGED: '凭证已停用或轮换，请刷新并重新预览。',
  MODEL_DISABLED: '模型不可用。',
  VALIDATION_FAILED: '请检查输入长度和参数。',
  NO_EVIDENCE: '没有足够的代码证据。请重新选择位置，或补充关键词。',
}
let disposed = false,
  timer: number | undefined
function clear() {
  clearTimeout(timer)
  propose.value = false
  active.value = undefined
  error.value = ''
  rating.value = undefined
  note.value = ''
}
async function run(fn: () => Promise<void>) {
  if (busy.value || disposed) return
  busy.value = true
  error.value = ''
  try {
    await fn()
  } catch (e) {
    if (e instanceof RequestError && [401, 403, 404].includes(e.status)) {
      clear()
      emit('error', e)
      return
    }
    error.value =
      e instanceof RequestError && problem[e.code]
        ? problem[e.code]!
        : '请求未完成。请刷新状态再操作，避免重复调用。'
  } finally {
    busy.value = false
  }
}
async function list() {
  history.value = (await request<{ items: RunItem[] }>(base)).items.filter(
    (r) => !props.ticket || r.issue?.number === props.ticket.number,
  )
  setHistoryPage(historyPage.value)
}
async function check(id: string) {
  clearTimeout(timer)
  const data = await request<Investigation>(base + '/' + id)
  if (disposed) return
  active.value = data
  if (pending.value) timer = window.setTimeout(() => run(() => check(id)), 1800)
  else {
    await list()
    if (props.ticket) emit('changed')
  }
}
const { bot, using, available, activeBot, refId, loadBot } = botChoice(
  props.api,
  'analysis',
  models,
  endpoints,
  selected,
  useKnowledge,
)
onMounted(() =>
  run(async () => {
    const data = await request<ModelList>(props.api.split('/repositories/')[0] + '/models')
    endpoints.value = data.endpoints
    models.value = choicesFor(data, props.api, props.ticket ? 'issue' : 'analysis')
    selected.value = models.value[0]?.id ?? ''
    await loadBot()
    await list()
  }),
)
onBeforeUnmount(() => {
  disposed = true
  clearTimeout(timer)
})
function preview() {
  void run(async () => {
    const row = await request<Round>(base + '/estimate', 'POST', {
      question: issue.value.trim(),
      issue: props.ticket ? { number: props.ticket.number, updatedAt: props.ticket.updatedAt } : undefined,
      modelId: selected.value,
      bot: refId.value,
      useKnowledge: useKnowledge.value,
      automatic: auto.value && local.value && (!activeBot.value || activeBot.value.mode === 'auto'),
      ...(include.value && props.file?.content ? { fileId: props.file.fileId, line: props.line } : {}),
    })
    active.value = { rounds: [row], reviews: [], commit: props.commit }
    await list()
  })
}
function send() {
  const r = round.value
  if (!r || r.status !== 'preview' || busy.value) return
  void run(async () => {
    await request(
      base + '/' + r.analysisId + '/confirm',
      'POST',
      { roundId: r.id, confirmed: true },
      undefined,
      { 'Idempotency-Key': r.id },
    )
    await check(r.analysisId)
  })
}
function open(id: string) {
  clear()
  void run(() => check(id))
}
function again(withNote = false) {
  const r = round.value
  if (r) {
    issue.value = r.question + (withNote && latest.value?.note ? '\n维护者补充：' + latest.value.note : '')
    if (models.value.some((m) => m.id === r.modelId)) selected.value = r.modelId
  }
  clear()
}
function setRating(value: string) {
  if (value in labels) rating.value = value as Review['rating']
}
function rate() {
  const id = round.value?.analysisId
  if (!id) return
  void run(async () => {
    await request(base + '/' + id + '/feedback', 'POST', {
      version: version.value,
      rating: rating.value,
      propose: propose.value,
      note: note.value.trim(),
    })
    rating.value = undefined
    note.value = ''
    await check(id)
    toast(propose.value ? '已保存反馈，重复知识候选不会再次登记' : '反馈已保存，已保留原报告')
    propose.value = false
  })
}
function download() {
  const id = round.value?.analysisId
  if (!id) return
  void run(async () => {
    const response = await fetch('/api/v1/' + base + '/' + id + '/export', {
      method: 'POST',
      cache: 'no-store',
      headers: { 'X-Merowl-Request': 'web', 'Content-Type': 'application/json' },
      body: JSON.stringify({ version: version.value }),
    })
    if (!response.ok) throw new RequestError(response.status, (await response.json()).code)
    const url = URL.createObjectURL(await response.blob())
    const a = document.createElement('a')
    a.href = url
    a.download = 'merowl-' + id + '-v' + version.value + '.zip'
    a.click()
    window.setTimeout(() => URL.revokeObjectURL(url), 3000)
  })
}
const words: Record<string, string> = { plan: '初筛', report: '复核', ...states }
const steps = computed(() =>
  report.value
    ? [
        { title: '尚需信息', items: report.value.missing },
        { title: '建议修复步骤', items: report.value.steps },
        { title: '回归测试 · 未执行', items: report.value.tests },
        { title: '验收标准', items: report.value.acceptance },
      ]
    : [],
)
const toolNames: Record<string, string> = { symbol: '定义', call: '调用', text: '正文', related: '关联关系' }
</script>
<template>
  <div class="anx-stack-4 investigation">
    <AlertBox v-if="error" tone="danger" :text="error" />
    <div v-if="!active || !round" class="anx-grid-main-side">
      <PanelBlock :title="ticket ? 'Issue #' + ticket.number + ' 分析' : '新建问题分析'">
        <template #actions>
          <div class="anx-row-2">
            <Icon name="activity" :size="16" />
            <code class="anx-tag">{{ commit.slice(0, 10) }}</code>
          </div>
        </template>
        <form @submit.prevent="preview" class="anx-stack-4">
          <div class="anx-field">
            <label class="anx-field__label" for="analysis-issue">问题描述</label>
            <textarea
              id="analysis-issue"
              v-model="issue"
              class="anx-textarea"
              rows="5"
              required
              minlength="4"
              maxlength="800"
              placeholder="描述预期行为、实际现象和复现步骤，尽量提供函数名或错误信息。"
            ></textarea>
          </div>
          <p class="anx-t-xs anx-t-muted" :class="{ 'counter-over': issue.length > 800 }">
            {{ issue.length }} / 800 · 不要提交密钥或敏感日志
          </p>
          <label v-if="file?.content" class="anx-checkline">
            <input type="checkbox" v-model="include" />
            <span class="anx-checkline__text">
              从 {{ file.path }} 第 {{ line }} 行附近开始
            </span>
          </label>
          <label class="anx-checkline">
            <input
              type="checkbox"
              v-model="useKnowledge"
              :disabled="!!activeBot && !activeBot.permissions.knowledge"
            />
            <span class="anx-checkline__text">检索已确认的项目知识，预览后随问题发送</span>
          </label>
          <label v-if="bot" class="anx-checkline">
            <input v-model="using" type="checkbox" :disabled="busy || !available" />
            <span class="anx-checkline__text">
              使用机器人 {{ bot.name }} · v{{ bot.version }}
              <small v-if="!available" class="checkline-note">
                当前绑定、权限或模型不可用。请在机器人管理中检查。
              </small>
            </span>
          </label>
          <p v-if="activeBot" class="anx-t-muted anx-t-xs">
            {{ activeBot.duties }} · 累计限额 ¥{{ activeBot.budget }}
          </p>
          <div class="anx-stack-2">
            <span class="anx-field__label">模型</span>
            <div class="anx-row-2 anx-wrap">
              <button
                v-for="m in models.filter((m) => !activeBot || activeBot.modelId === m.id)"
                :key="m.id"
                type="button"
                class="anx-btn anx-btn--sm choice-btn"
                :class="selected === m.id ? 'anx-btn--primary' : 'anx-btn--ghost'"
                :aria-pressed="selected === m.id"
                @click="selected = m.id"
              >
                {{ m.model }} · {{ m.credentialName ?? '免密' }} · {{ m.endpoint }}
              </button>
            </div>
            <p v-if="!models.length && !busy" class="anx-t-muted anx-t-sm">
              请先在「模型与用量」添加可用模型。
            </p>
          </div>
          <label v-if="local && (!activeBot || activeBot.mode === 'auto')" class="anx-checkline">
            <input type="checkbox" v-model="auto" />
            <span class="anx-checkline__text">
              允许本地模型自动补查和复核（最多三轮）
            </span>
          </label>
          <p class="anx-t-muted anx-t-xs">
            {{ local ? '仅使用所选本机端点。' : '外部端点每轮均需人工确认。' }} 最多两轮，不执行源码或写回平台。
          </p>
          <div>
            <button
              type="submit"
              class="anx-btn anx-btn--primary"
              :disabled="busy || !selected || issue.trim().length < 4 || issue.length > 800"
            >
              <span v-if="busy" class="anx-btn__spinner" aria-hidden="true"></span>
              检索并预览
            </button>
          </div>
        </form>
      </PanelBlock>
      <PanelBlock title="本快照的分析记录" tight>
        <div v-if="history.length" class="history-body anx-stack-2">
          <button
            type="button"
            class="anx-btn anx-btn--ghost anx-btn--sm anx-btn--block history-btn"
            v-for="r in pagedHistory"
            :key="r.id"
            :disabled="busy"
            :title="r.question"
            @click="open(r.id)"
          >
            <span>{{ r.question.slice(0, 65) }}</span>
            <small class="anx-t-xs anx-t-muted">
              {{ new Date(r.createdAt).toLocaleString() }} ·
              {{ r.phase === 'plan' ? '初筛' : r.phase === 'refine' ? '补查' : '复核' }} ·
              {{ words[r.status] }}
            </small>
          </button>
        </div>
        <EmptyState
          v-else
          title="暂无分析记录"
          text="暂无记录，首次检索后可在这里继续。"
        />
        <TablePager
          v-if="history.length"
          :total="history.length"
          :page="historyPage"
          :page-size="historyPageSize"
          :sizes="[historyPageSize]"
          @update:page="setHistoryPage"
        />
      </PanelBlock>
    </div>
    <template v-else>
      <div class="anx-row-2 anx-wrap">
        <button type="button" class="anx-btn anx-btn--quiet anx-btn--sm" :disabled="busy" @click="clear">
          <Icon name="list" :size="14" /> 分析记录
        </button>
        <Badge :text="states[round.status]" :tone="stateTones[round.status] ?? 'neutral'" />
        <div class="anx-row-2 anx-wrap anx-push">
          <button
            type="button"
            class="anx-btn anx-btn--quiet anx-btn--sm"
            :disabled="busy"
            @click="open(round.analysisId)"
          >
            刷新状态
          </button>
          <button
            v-if="!pending"
            type="button"
            class="anx-btn anx-btn--ghost anx-btn--sm"
            @click="again(false)"
          >
            重新分析
          </button>
        </div>
      </div>
      <section class="anx-panel">
        <div class="anx-panel__body anx-stack-4">
          <div class="anx-stack-2">
            <strong class="anx-t-strong">{{ round.question }}</strong>
            <p v-if="report?.triage" class="anx-t-muted anx-t-xs">
              自动分类 · {{ report.triage.kind }} · {{ report.triage.priority }} ·
              {{ report.triage.source === 'model' ? '模型建议' : '规则初筛' }}　请在 Issue 中心审核草稿。
            </p>
          </div>
          <details v-if="round.bot" open class="disclosure">
            <summary>
              机器人 {{ round.bot.name }} · v{{ round.bot.version }} · {{ round.bot.tone }}
            </summary>
            <div class="anx-stack-2 disclosure-body">
              <p class="anx-t-sm prompt-text">{{ round.bot.duties }}</p>
              <p class="anx-t-sm prompt-text">{{ round.bot.prompt }}</p>
            </div>
          </details>
          <details v-if="round.context.knowledge?.length" open class="disclosure">
            <summary>本次提供的项目知识 · {{ round.context.knowledge.length }} 条</summary>
            <div class="anx-stack-2 disclosure-body">
              <p v-for="k in round.context.knowledge" :key="k.id" class="anx-t-sm">
                <strong v-if="k.channels?.includes('已确认纠正')">已确认纠正 · </strong>
                {{ k.path ?? '本快照' }} · v{{ k.version }} · {{ k.body }}
                <small v-if="k.channels?.length" class="anx-t-xs anx-t-muted">
                  命中 · {{ k.channels.join(' / ') }}
                </small>
              </p>
            </div>
          </details>
          <p v-else class="anx-t-muted anx-t-xs">本次未附带已确认知识</p>
          <p
            v-if="report?.missing.length && !report.warnings.length"
            class="anx-t-muted anx-t-xs"
          >
            需要补充的问题已汇总至「知识库 → 待确认」。确认后可重新分析。
          </p>
          <p class="anx-t-muted anx-t-xs">
            {{ round.context.model }} · {{ round.context.endpoint }} · {{ commit.slice(0, 12) }}
          </p>
          <p v-if="round.context.reviewer" class="anx-t-muted anx-t-xs">
            独立复核模型 · {{ round.context.reviewer.model }}（{{ round.context.reviewer.endpoint }}）
          </p>
          <p v-if="round.context.adaptive" class="anx-t-muted anx-t-xs">
            缺少完整定义时最多追加一轮本地零费率补查。
          </p>
          <div class="anx-stack-2">
            <div v-for="r in active.rounds" :key="r.id" class="stage">
              <div class="anx-row-2 anx-wrap">
                <b class="anx-t-sm">
                  {{
                    r.phase === 'plan'
                      ? '初筛与工具规划'
                      : r.phase === 'refine'
                        ? '补充检索规划'
                        : '证据复核与修复方案'
                  }}
                </b>
                <Badge :text="states[r.status]" :tone="stateTones[r.status] ?? 'neutral'" />
              </div>
              <small class="anx-t-xs anx-t-muted">
                {{ r.inputTokens ?? '–' }} 输入 / {{ r.outputTokens ?? '–' }} 输出 ·
                {{ r.cost === null ? '预留 ¥' + Number(r.reserved) : '估算 ¥' + Number(r.cost) }}
              </small>
            </div>
          </div>
          <AlertBox
            v-if="pending"
            tone="info"
            text="后台正在处理，可离开页面后从本快照的分析记录继续查看。"
          />
          <AlertBox
            v-if="round.failure"
            tone="danger"
            :text="
              round.failure +
              ' · ' +
              (round.status === 'unknown'
                ? '结果未知，请先核账，切勿重复发送。'
                : '未生成完整报告，请核实模型、权限与预算。')
            "
          />
          <details v-if="round.context.plan" class="disclosure">
            <summary>
              排查记录 · {{ toolNames[round.context.plan.tool] }} / {{ round.context.plan.query }}
            </summary>
            <div class="anx-stack-2 disclosure-body">
              <p class="anx-t-sm">初步假设：{{ round.context.plan.hypothesis }}</p>
              <p class="anx-t-sm">核查条件：{{ round.context.plan.check }}</p>
              <p v-for="(s, i) in round.context.trace" :key="i" class="anx-t-sm">{{ s }}</p>
            </div>
          </details>
        </div>
      </section>
      <div v-if="report" class="anx-grid-main-side">
        <section class="anx-panel">
          <div class="anx-panel__body anx-stack-4">
            <div class="anx-row-2 anx-wrap">
              <h2 class="anx-t-h2">问题分析报告</h2>
              <Badge
                :text="'v' + version + ' · L' + (latest?.rating === 'confirmed' ? 4 : report.level)"
                tone="brand"
              />
            </div>
            <p class="anx-t-sm">{{ report.summary }}</p>
            <p v-if="report.anchor" class="anx-t-sm">
              已核对原文 · {{ report.anchor.id }} 第 {{ report.anchor.line }} 行
              <code>{{ report.anchor.quote }}</code>
            </p>
            <div v-if="report.support.length" class="anx-row-2 anx-wrap">
              <button
                type="button"
                class="anx-btn anx-btn--quiet anx-btn--sm choice-btn"
                v-for="e in round.evidence.filter((item) => report?.support.includes(item.id))"
                :key="e.id"
                @click="emit('open', e.fileId, e.line, e.endLine)"
              >
                {{ e.id }} · {{ e.path }}:{{ e.line }}–{{ e.endLine }}
              </button>
            </div>
            <div class="anx-alert anx-alert--info">
              <Icon name="shield" :size="18" />
              <div class="anx-alert__body anx-stack-2">
                <p class="anx-alert__title">
                  {{ latest?.rating === 'confirmed' ? '维护者已确认' : '待验证的原因' }}
                </p>
                <p class="anx-alert__text">{{ report.hypothesis }}</p>
                <template v-if="latest">
                  <p class="anx-alert__text anx-t-strong">维护者反馈 · {{ labels[latest.rating] }}</p>
                  <p v-if="latest.note" class="anx-alert__text">{{ latest.note }}</p>
                </template>
              </div>
            </div>
            <AlertBox
              v-if="report.warnings.length"
              tone="warn"
              :text="report.warnings.join(' · ')"
            />
            <div class="anx-stack-2">
              <h3 class="anx-t-h3">反证与其他解释</h3>
              <p class="anx-t-sm">{{ report.counter }}</p>
            </div>
            <div class="anx-stack-2">
              <h3 class="anx-t-h3">影响与风险</h3>
              <p class="anx-t-sm">{{ report.impact }}</p>
            </div>
            <template v-for="step in steps" :key="step.title">
              <div v-if="step.items.length" class="anx-stack-2">
                <h3 class="anx-t-h3">{{ step.title }}</h3>
                <ol class="step-list">
                  <li v-for="(s, i) in step.items" :key="i" class="anx-t-sm">{{ s }}</li>
                </ol>
              </div>
            </template>
          </div>
        </section>
        <div class="anx-stack-4">
          <PanelBlock title="开发交接">
            <div class="anx-stack-3">
              <p class="anx-t-muted anx-t-sm">
                导出五份 Markdown 与一份引用清单。问题和反馈会写入文件，分享前请检查敏感信息。
              </p>
              <div>
                <button
                  type="button"
                  class="anx-btn anx-btn--primary"
                  @click="download"
                  :disabled="busy"
                >
                  <span v-if="busy" class="anx-btn__spinner" aria-hidden="true"></span>
                  <Icon name="file" :size="16" /> 导出任务包
                </button>
              </div>
            </div>
          </PanelBlock>
          <form class="anx-panel" @submit.prevent="rate">
            <div class="anx-panel__head">
              <div>
                <h2 class="anx-t-h2">维护者反馈</h2>
              </div>
            </div>
            <div class="anx-panel__body anx-stack-4">
              <label class="anx-checkline">
                <input
                  type="checkbox"
                  v-model="useKnowledge"
                  :disabled="!!activeBot && !activeBot.permissions.knowledge"
                />
                <span class="anx-checkline__text">检索已确认的项目知识，预览后随问题发送</span>
              </label>
              <div class="anx-row-2 anx-wrap">
                <button
                  v-for="(title, k) in labels"
                  :key="k"
                  type="button"
                  class="anx-btn anx-btn--sm"
                  :class="rating === k ? 'anx-btn--primary' : 'anx-btn--ghost'"
                  :disabled="k === 'confirmed' && report.level < 2"
                  :aria-pressed="rating === k"
                  @click="setRating(k)"
                >
                  {{ title }}
                </button>
              </div>
              <div class="anx-field">
                <label class="anx-field__label" for="analysis-note">反馈说明</label>
                <textarea
                  id="analysis-note"
                  v-model="note"
                  aria-label="反馈说明"
                  class="anx-textarea"
                  maxlength="1600"
                  placeholder="补充验证依据、纠正原因或修复建议"
                ></textarea>
              </div>
              <label class="anx-checkline">
                <input type="checkbox" v-model="propose" />
                <span class="anx-checkline__text">同时提交为待确认知识（4–380 字，审核后生效）</span>
              </label>
              <div class="anx-row-2 anx-wrap">
                <button
                  type="submit"
                  class="anx-btn anx-btn--primary"
                  :disabled="
                    busy ||
                    (propose && (note.trim().length < 4 || note.trim().length > 380)) ||
                    !rating ||
                    (rating !== 'correct' && note.trim().length < 4)
                  "
                >
                  <span v-if="busy" class="anx-btn__spinner" aria-hidden="true"></span>
                  保存反馈
                </button>
                <button v-if="latest?.note" type="button" class="anx-btn anx-btn--quiet anx-btn--sm" @click="again(true)">
                  带入最新反馈重新分析
                </button>
              </div>
              <p class="anx-t-muted anx-t-xs">仅明确确认根因并提交依据后显示 L4。反馈不自动成为业务规则。</p>
              <details v-if="active.reviews.length" class="disclosure">
                <summary>反馈历史</summary>
                <div class="anx-stack-2 disclosure-body">
                  <p v-for="v in active.reviews" :key="v.version" class="anx-t-sm">
                    v{{ v.version }} · {{ labels[v.rating] }} {{ v.note }}
                  </p>
                </div>
              </details>
            </div>
          </form>
        </div>
      </div>
      <section class="anx-panel">
        <div class="anx-panel__body anx-stack-4">
          <h2 class="anx-t-h2">{{ round.status === 'preview' ? '核对发送内容' : '证据与源码' }}</h2>
          <div v-if="round.status === 'preview'" class="anx-alert anx-alert--warn">
            <Icon name="alert-triangle" :size="18" />
            <div class="anx-alert__body">
              <p class="anx-alert__text">
                本轮预估输入 {{ round.estimate }} Token，预留 ¥{{ Number(round.reserved) }}。{{
                  round.phase === 'plan' ? '全程预计最多预留 ¥' + Number(round.context.limit) + '。' : ''
                }}{{ round.context.automatic ? '已允许本地自动复核。' : '每轮分别确认。' }} 报价有效至
                {{ new Date(round.expires).toLocaleTimeString() }}。将发送问题、相对路径、片段及已有假设。
              </p>
            </div>
          </div>
          <p v-if="!round.evidence.length" class="anx-t-muted anx-t-sm">
            暂无匹配片段，不能据此确认根因。
          </p>
          <div v-for="e in round.evidence" :key="e.id" class="anx-stack-2 item">
            <div class="anx-row-2 anx-wrap">
              <button
                type="button"
                class="anx-btn anx-btn--quiet anx-btn--sm choice-btn"
                @click="emit('open', e.fileId, e.line, e.endLine)"
              >
                {{ e.id }} · {{ e.path }}:{{ e.line }}–{{ e.endLine }}
              </button>
              <Badge v-if="report?.support.includes(e.id)" text="支持依据" tone="ok" />
            </div>
            <pre class="anx-code anx-code--wrap proof-code">{{ e.excerpt }}</pre>
          </div>
          <div v-if="round.status === 'preview'">
            <button
              type="button"
              class="anx-btn anx-btn--primary"
              :disabled="busy"
              @click="send"
            >
              <span v-if="busy" class="anx-btn__spinner" aria-hidden="true"></span>
              {{
                round.phase === 'plan'
                  ? '确认开始排查'
                  : round.phase === 'refine'
                    ? '确认补查'
                    : '确认复核并生成报告'
              }}
            </button>
          </div>
        </div>
      </section>
    </template>
  </div>
</template>
<style scoped>
.investigation {
  overflow-wrap: anywhere;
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
.history-body {
  padding: var(--sp-6) var(--sp-6) 0;
}
.history-btn {
  flex-direction: column;
  align-items: stretch;
  justify-content: center;
  gap: 4px;
  height: auto;
  min-height: 48px;
  padding: 10px 12px;
  white-space: normal;
  text-align: left;
  overflow-wrap: anywhere;
}
.history-btn > span {
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  font-weight: 600;
  line-height: 1.45;
  text-align: left;
  white-space: normal;
  overflow-wrap: anywhere;
}
.history-btn > small {
  display: block;
  font-weight: 500;
  line-height: 1.4;
  white-space: normal;
}
.item {
  padding-top: 12px;
  border-top: 1px solid var(--border);
}
.stage {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 12px 0;
  border-top: 1px solid var(--border);
}
.disclosure > summary {
  cursor: pointer;
  font-size: 14px;
  font-weight: 600;
  overflow-wrap: anywhere;
}
.disclosure-body {
  margin-top: 10px;
}
.prompt-text {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.proof-code {
  max-height: 200px;
  overflow: auto;
}
.step-list {
  padding-left: 22px;
  margin: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.counter-over {
  color: var(--danger);
}
.checkline-note {
  display: block;
  margin-top: 2px;
  font-size: 12px;
  color: var(--danger);
}
</style>
