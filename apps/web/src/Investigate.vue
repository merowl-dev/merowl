<script setup lang="ts">
import { botChoice } from './bot-choice'
import { choicesFor, type ModelList } from './model-routing'
import { computed, ref, onMounted, onBeforeUnmount } from 'vue'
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
  <div class="stack investigation">
    <div v-if="error" role="alert">{{ error }}</div>
    <div v-if="!active || !round" class="split">
      <form class="panel box stack" @submit.prevent="preview">
        <div class="row">
          <Icon name="activity" />
          <h2>{{ ticket ? 'Issue #' + ticket.number + ' 分析' : '新建问题分析' }}</h2>
          <code class="end">{{ commit.slice(0, 10) }}</code>
        </div>
        <label
          >问题描述<textarea
            v-model="issue"
            class="anx-textarea"
            rows="5"
            required
            minlength="4"
            maxlength="800"
            placeholder="描述预期行为、实际现象和复现步骤，尽量提供函数名或错误信息。"
          ></textarea>
        </label>
        <small :class="{ warn: issue.length > 800 }">{{ issue.length }} / 800 · 不要提交密钥或敏感日志</small>
        <label v-if="file?.content"
          ><input type="checkbox" v-model="include" /> 从 {{ file.path }} 第 {{ line }} 行附近开始</label
        >
        <label
          ><input
            type="checkbox"
            v-model="useKnowledge"
            :disabled="!!activeBot && !activeBot.permissions.knowledge"
          />
          检索已确认的项目知识，预览后随问题发送</label
        >
        <label v-if="bot"
          ><input v-model="using" type="checkbox" :disabled="busy || !available" /> 使用机器人
          {{ bot.name }} · v{{ bot.version
          }}<small v-if="!available">当前绑定、权限或模型不可用。请在机器人管理中检查。</small></label
        >
        <small v-if="activeBot">{{ activeBot.duties }} · 累计限额 ¥{{ activeBot.budget }}</small>
        <div class="choices">
          <button
            v-for="m in models.filter((m) => !activeBot || activeBot.modelId === m.id)"
            :key="m.id"
            type="button"
            :aria-pressed="selected === m.id"
            @click="selected = m.id"
          >
            {{ m.model }} · {{ m.credentialName ?? '免密' }} · {{ m.endpoint }}
          </button>
        </div>
        <p v-if="!models.length && !busy">请先在「模型与用量」添加可用模型。</p>
        <label v-if="local && (!activeBot || activeBot.mode === 'auto')"
          ><input type="checkbox" v-model="auto" /> 允许本地模型自动补查和复核（最多三轮）</label
        >
        <small
          >{{
            local ? '仅使用所选本机端点。' : '外部端点每轮均需人工确认。'
          }}
          最多两轮，不执行源码或写回平台。</small
        >
        <button
          class="anx-btn primary"
          :disabled="busy || !selected || issue.trim().length < 4 || issue.length > 800"
        >
          检索并预览
        </button>
      </form>
      <section class="panel box stack">
        <h2>本快照的分析记录</h2>
        <button class="option" v-for="r in history" :key="r.id" :disabled="busy" @click="open(r.id)">
          <span
            >{{ r.question.slice(0, 65)
            }}<small
              >{{ new Date(r.createdAt).toLocaleString() }} ·
              {{ r.phase === 'plan' ? '初筛' : r.phase === 'refine' ? '补查' : '复核' }} ·
              {{ words[r.status] }}</small
            ></span
          >
        </button>
        <p v-if="!history.length">暂无记录，首次检索后可在这里继续。</p>
      </section>
    </div>
    <template v-else>
      <div class="row wrap">
        <button class="link" :disabled="busy" @click="clear"><Icon name="list" />分析记录</button>
        <span class="count">{{ states[round.status] }}</span>
        <button class="link end" :disabled="busy" @click="open(round.analysisId)">刷新状态</button>
        <button class="secondary" v-if="!pending" @click="again(false)">重新分析</button>
      </div>
      <section class="panel box stack">
        <strong>{{ round.question }}</strong
        ><small v-if="report?.triage"
          >自动分类 · {{ report.triage.kind }} · {{ report.triage.priority }} ·
          {{ report.triage.source === 'model' ? '模型建议' : '规则初筛' }}　请在 Issue 中心审核草稿。</small
        >
        <details v-if="round.bot" open>
          <summary>机器人 {{ round.bot.name }} · v{{ round.bot.version }} · {{ round.bot.tone }}</summary>
          <p>{{ round.bot.duties }}</p>
          <p>{{ round.bot.prompt }}</p>
        </details>
        <details v-if="round.context.knowledge?.length" open>
          <summary>本次提供的项目知识 · {{ round.context.knowledge.length }} 条</summary>
          <p v-for="k in round.context.knowledge" :key="k.id">
            <strong v-if="k.channels?.includes('已确认纠正')">已确认纠正 · </strong>
            {{ k.path ?? '本快照' }} · v{{ k.version }} · {{ k.body
            }}<small v-if="k.channels?.length">命中 · {{ k.channels.join(' / ') }}</small>
          </p>
        </details>
        <small v-else>本次未附带已确认知识</small>
        <small v-if="report?.missing.length && !report.warnings.length"
          >需要补充的问题已汇总至「知识库 → 待确认」。确认后可重新分析。</small
        >
        <small>{{ round.context.model }} · {{ round.context.endpoint }} · {{ commit.slice(0, 12) }}</small>
        <small v-if="round.context.reviewer"
          >独立复核模型 · {{ round.context.reviewer.model }}（{{ round.context.reviewer.endpoint }}）</small
        >
        <small v-if="round.context.adaptive">缺少完整定义时最多追加一轮本地零费率补查。</small>
        <div v-for="r in active.rounds" :key="r.id" class="stage">
          <b>{{
            r.phase === 'plan'
              ? '初筛与工具规划'
              : r.phase === 'refine'
                ? '补充检索规划'
                : '证据复核与修复方案'
          }}</b>
          <span>{{ states[r.status] }}</span>
          <small
            >{{ r.inputTokens ?? '–' }} 输入 / {{ r.outputTokens ?? '–' }} 输出 ·
            {{ r.cost === null ? '预留 ¥' + Number(r.reserved) : '估算 ¥' + Number(r.cost) }}</small
          >
        </div>
        <p v-if="pending" role="status">后台正在处理，可离开页面后从本快照的分析记录继续查看。</p>
        <p v-if="round.failure" role="alert">
          {{ round.failure }} ·
          {{
            round.status === 'unknown'
              ? '结果未知，请先核账，切勿重复发送。'
              : '未生成完整报告，请核实模型、权限与预算。'
          }}
        </p>
        <details v-if="round.context.plan">
          <summary>
            排查记录 · {{ toolNames[round.context.plan.tool] }} / {{ round.context.plan.query }}
          </summary>
          <p>初步假设：{{ round.context.plan.hypothesis }}</p>
          <p>核查条件：{{ round.context.plan.check }}</p>
          <p v-for="(s, i) in round.context.trace" :key="i">{{ s }}</p>
        </details>
      </section>
      <div v-if="report" class="split report">
        <section class="panel box stack">
          <div class="row wrap">
            <h2>问题分析报告</h2>
            <b class="count">v{{ version }} · L{{ latest?.rating === 'confirmed' ? 4 : report.level }}</b>
          </div>
          <p>{{ report.summary }}</p>
          <p v-if="report.anchor">
            已核对原文 · {{ report.anchor.id }} 第 {{ report.anchor.line }} 行
            <code style="overflow-wrap: anywhere">{{ report.anchor.quote }}</code>
          </p>
          <div v-if="report.support.length" class="row wrap">
            <button
              class="link"
              v-for="e in round.evidence.filter((item) => report?.support.includes(item.id))"
              :key="e.id"
              @click="emit('open', e.fileId, e.line, e.endLine)"
            >
              {{ e.id }} · {{ e.path }}:{{ e.line }}–{{ e.endLine }}
            </button>
          </div>
          <div class="summary stack">
            <b>{{ latest?.rating === 'confirmed' ? '维护者已确认' : '待验证的原因' }}</b
            >{{ report.hypothesis }}
            <div v-if="latest">
              <b>维护者反馈 · {{ labels[latest.rating] }}</b>
              <p>{{ latest.note }}</p>
            </div>
          </div>
          <p v-if="report.warnings.length" class="warn">{{ report.warnings.join(' · ') }}</p>
          <b>反证与其他解释</b>
          <p>{{ report.counter }}</p>
          <b>影响与风险</b>
          <p>{{ report.impact }}</p>
          <template v-for="step in steps" :key="step.title"
            ><template v-if="step.items.length"
              ><b>{{ step.title }}</b>
              <ol>
                <li v-for="(s, i) in step.items" :key="i">{{ s }}</li>
              </ol></template
            ></template
          >
        </section>
        <div class="stack">
          <section class="panel box stack">
            <h2>开发交接</h2>
            <p>导出五份 Markdown 与一份引用清单。问题和反馈会写入文件，分享前请检查敏感信息。</p>
            <button class="anx-btn primary" @click="download" :disabled="busy">
              <Icon name="file" />导出任务包
            </button>
          </section>
          <form class="panel box stack" @submit.prevent="rate">
            <h2>维护者反馈</h2>
            <label
              ><input
                type="checkbox"
                v-model="useKnowledge"
                :disabled="!!activeBot && !activeBot.permissions.knowledge"
              />
              检索已确认的项目知识，预览后随问题发送</label
            >
            <div class="choices">
              <button
                v-for="(title, k) in labels"
                :key="k"
                type="button"
                :disabled="k === 'confirmed' && report.level < 2"
                :aria-pressed="rating === k"
                @click="rating = k"
              >
                {{ title }}
              </button>
            </div>
            <textarea
              v-model="note"
              aria-label="反馈说明"
              class="anx-textarea"
              maxlength="1600"
              placeholder="补充验证依据、纠正原因或修复建议"
            ></textarea>
            <label
              ><input type="checkbox" v-model="propose" /> 同时提交为待确认知识（4–380 字，审核后生效）</label
            >
            <button
              class="secondary"
              :disabled="
                busy ||
                (propose && (note.trim().length < 4 || note.trim().length > 380)) ||
                !rating ||
                (rating !== 'correct' && note.trim().length < 4)
              "
            >
              保存反馈
            </button>
            <button v-if="latest?.note" type="button" class="link" @click="again(true)">
              带入最新反馈重新分析
            </button>
            <small>仅明确确认根因并提交依据后显示 L4。反馈不自动成为业务规则。</small>
            <details v-if="active.reviews.length">
              <summary>反馈历史</summary>
              <p v-for="v in active.reviews" :key="v.version">
                v{{ v.version }} · {{ labels[v.rating] }} {{ v.note }}
              </p>
            </details>
          </form>
        </div>
      </div>
      <section class="panel box stack">
        <h2>{{ round.status === 'preview' ? '核对发送内容' : '证据与源码' }}</h2>
        <p v-if="round.status === 'preview'">
          本轮预估输入 {{ round.estimate }} Token，预留 ¥{{ Number(round.reserved) }}。{{
            round.phase === 'plan' ? '全程预计最多预留 ¥' + Number(round.context.limit) + '。' : ''
          }}{{ round.context.automatic ? '已允许本地自动复核。' : '每轮分别确认。' }} 报价有效至
          {{ new Date(round.expires).toLocaleTimeString() }}。将发送问题、相对路径、片段及已有假设。
        </p>
        <p v-if="!round.evidence.length">暂无匹配片段，不能据此确认根因。</p>
        <div class="stack proof" v-for="e in round.evidence" :key="e.id">
          <button class="link" @click="emit('open', e.fileId, e.line, e.endLine)">
            {{ e.id }} · {{ e.path }}:{{ e.line }}–{{ e.endLine }}
            <span v-if="report?.support.includes(e.id)" class="count">支持依据</span>
          </button>
          <pre>{{ e.excerpt }}</pre>
        </div>
        <button v-if="round.status === 'preview'" class="anx-btn primary" :disabled="busy" @click="send">
          {{
            round.phase === 'plan'
              ? '确认开始排查'
              : round.phase === 'refine'
                ? '确认补查'
                : '确认复核并生成报告'
          }}
        </button>
      </section>
    </template>
  </div>
</template>
<style scoped>
.wrap,
.stage {
  flex-wrap: wrap;
}
.investigation {
  overflow-wrap: anywhere;
}
.stage {
  display: flex;
  gap: 12px;
  align-items: center;
  padding: 10px 0;
  border-top: 1px solid var(--border);
}
.stage small {
  margin-left: auto;
}
small {
  display: block;
}
summary {
  cursor: pointer;
  color: var(--purple-text);
}
details p {
  margin: 8px 0;
}
.proof {
  gap: 5px;
}
.proof pre {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  max-height: 170px;
  padding: 14px;
}
.investigation .report {
  grid-template-columns: minmax(0, 1.7fr) minmax(290px, 1fr);
  align-items: start;
}
ol {
  padding-left: 22px;
  margin: 0;
}
li + li {
  margin-top: 8px;
}
[role='alert'] {
  color: var(--danger);
}
@media (max-width: 900px) {
  .investigation .report {
    grid-template-columns: minmax(0, 1fr);
  }
  .stage small {
    margin: 0;
  }
}
</style>
