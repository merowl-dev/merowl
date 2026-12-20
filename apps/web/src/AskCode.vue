<script setup lang="ts">
import { botChoice } from './bot-choice'
import { choicesFor, type ModelList } from './model-routing'
import MaterialLink from './MaterialLink.vue'
import { computed, ref, watch, onBeforeUnmount, onMounted } from 'vue'
import type { Answer, Model, Endpoint, CodeBody, Candidate, ContextItem } from '@merowl/contracts'
import { request, RequestError } from './session'
import Icon from './design/vue/ui/Icon.vue'
const props = defineProps<{ extract?: boolean; api: string; file?: CodeBody; line: number; commit: string }>()
const emit = defineEmits<{
  open: [id: string, line: number, end: number]
  draft: [item: Candidate, source: ContextItem]
  error: [e: unknown]
}>()
const models = ref<Model[]>([]),
  endpoints = ref<Endpoint[]>([]),
  selected = ref(''),
  useKnowledge = ref(true),
  question = ref(props.extract ? '提取选段中有依据的模块职责、业务规则、架构约束和编码规范。' : ''),
  error = ref('')
const include = ref(!!props.file?.content),
  result = ref<Answer>(),
  busy = ref(false)
const recent = ref<Pick<Answer, 'id' | 'question' | 'status'>[]>([])
const choice = computed(() => models.value.find((m) => m.id === selected.value))
const quotedModel = computed(() => models.value.find((m) => m.id === result.value?.modelId))
const estimateCost = computed(() => {
  if (!result.value || !quotedModel.value) return null
  const price = quotedModel.value
  return Number(((result.value.estimate * Number(price.input) + 256 * Number(price.output)) / 1e6).toFixed(8))
})
const local = computed(() => endpoints.value.find((e) => e.url === choice.value?.endpoint)?.local)
const waiting = computed(() => result.value && ['queued', 'sending'].includes(result.value.status))
const messages: Record<string, string> = {
  VERSION_MISMATCH: '知识已更新，需要重新检索并预估费用。',
  NO_EVIDENCE: '没有找到可用证据，请选择文件或在问题中提供具体函数名。',
  BUDGET_EXHAUSTED: '模型预算不足，未发起调用。',
  ESTIMATE_STALE: '报价已过期，请重新预估。',
  BOT_CHANGED: '机器人配置已失效，请刷新后重新预览。',
  BOT_DENIED: '当前机器人无此任务、资料或模型权限。',
  CONTEXT_LIMIT: '机器人提示和材料过长，请缩短后重新预览。',
  BINDING_CHANGED: '仓库任务绑定已变化，请刷新后重新选择模型。',
  CREDENTIAL_CHANGED: '凭证已停用或轮换，请刷新并重新预览。',
  MODEL_DISABLED: '模型未启用。',
  POLICY_DENIED: '端点或仓库授权失效。',
  KEY_UNAVAILABLE: '主密钥不可用。',
}
let timer: number | undefined,
  disposed = false,
  requestKey = ''
const path = props.api + '/questions'
async function run(fn: () => Promise<void>) {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    await fn()
  } catch (e) {
    if (e instanceof RequestError && [401, 403, 404].includes(e.status)) emit('error', e)
    error.value =
      e instanceof RequestError && messages[e.code]
        ? messages[e.code]!
        : '暂时无法读取结果，请刷新状态，不要重复发送。'
  } finally {
    busy.value = false
  }
}
async function poll() {
  if (!result.value || disposed) return
  const data = await request<Answer>(path + '/' + result.value.id)
  if (disposed) return
  result.value = data
  recent.value = [
    { id: data.id, question: data.question, status: data.status },
    ...recent.value.filter((q) => q.id !== data.id),
  ].slice(0, 10)
  if (waiting.value) timer = window.setTimeout(() => run(poll), 1500)
}
const { bot, using, available, activeBot, refId, loadBot } = botChoice(
  props.api,
  'ask',
  models,
  endpoints,
  selected,
  useKnowledge,
)
onMounted(() =>
  run(async () => {
    recent.value = (await request<{ items: typeof recent.value }>(path)).items
    const data = await request<ModelList>(props.api.split('/repositories/')[0] + '/models')
    endpoints.value = data.endpoints
    models.value = choicesFor(data, props.api, props.extract ? 'extract' : 'ask')
    selected.value = models.value[0]?.id ?? ''
    if (!props.extract) await loadBot()
  }),
)
watch([using, selected, useKnowledge, question, include, () => props.file?.fileId, () => props.line], () => {
  if (result.value?.status === 'preview') result.value = undefined
})
onBeforeUnmount(() => {
  disposed = true
  clearTimeout(timer)
})
function viewHistory(id: string) {
  void run(async () => {
    const answer = await request<Answer>(path + '/' + id)
    result.value = answer
    useKnowledge.value = answer.context?.mode === 'knowledge'
    question.value = answer.question
    if (models.value.some((m) => m.id === answer.modelId)) selected.value = answer.modelId
    if (waiting.value) await poll()
  })
}
function estimate() {
  void run(async () => {
    result.value = await request<Answer>(path + '/estimate', 'POST', {
      modelId: selected.value,
      bot: refId.value,
      question: question.value,
      mode: props.extract ? 'extract' : useKnowledge.value ? 'knowledge' : undefined,
      ...((props.extract || include.value) && props.file?.content
        ? { fileId: props.file.fileId, line: props.line }
        : {}),
    })
    requestKey = crypto.randomUUID()
  })
}
function adopt(d: Candidate) {
  const source = result.value?.evidence.find((e) => e.id === d.source)
  if (source) emit('draft', d, source)
}
function send() {
  const quote = result.value
  if (!quote || quote.status !== 'preview') return
  void run(async () => {
    await request(path + '/' + quote.id + '/confirm', 'POST', { confirmed: true }, undefined, {
      'Idempotency-Key': requestKey,
    })
    quote.status = 'queued'
    await poll()
  })
}
</script>
<template>
  <section class="panel box stack ask">
    <div class="row">
      <Icon name="zap" />
      <h2>{{ extract ? 'AI 知识提取' : '代码与知识问答' }}</h2>
      <code class="end">{{ commit.slice(0, 10) }}</code>
    </div>
    <p v-if="!models.length && !busy">请在左侧「模型与用量」添加并启用服务。</p>
    <form v-else class="stack" @submit.prevent="estimate">
      <label v-if="bot"
        ><input v-model="using" type="checkbox" :disabled="busy || !available" /> 使用机器人 {{ bot.name }} ·
        v{{ bot.version
        }}<small v-if="!available">当前绑定、权限或模型不可用。请在机器人管理中检查。</small></label
      >
      <small v-if="activeBot">{{ activeBot.duties }} · 累计限额 ¥{{ activeBot.budget }}</small>
      <div class="choices">
        <button
          v-for="m in models.filter((m) => !activeBot || activeBot.modelId === m.id)"
          :key="m.id"
          type="button"
          :aria-pressed="m.id === selected"
          :disabled="busy || waiting"
          @click="selected = m.id"
        >
          {{ m.model }} · {{ m.credentialName ?? '免密' }} · {{ m.endpoint }}
        </button>
      </div>
      <small v-if="extract">仅发送所选位置附近的片段。模型需要支持 JSON，提取结果仅作候选。</small>
      <label v-else
        ><input
          type="checkbox"
          v-model="useKnowledge"
          :disabled="busy || waiting || (!!activeBot && !activeBot.permissions.knowledge)"
        />
        检索本快照已确认知识</label
      >
      <label v-if="file?.content && !extract"
        ><input type="checkbox" v-model="include" :disabled="busy || waiting" /> 包含 {{ file.path }} 第
        {{ line }} 行附近代码</label
      >
      <textarea
        class="anx-textarea"
        v-model.trim="question"
        :disabled="busy || waiting"
        :aria-label="extract ? '提取要求' : '代码问题'"
        required
        minlength="2"
        maxlength="800"
        placeholder="输入问题，尽量包含函数名或错误文本"
      ></textarea>
      <button
        v-if="!waiting"
        class="secondary"
        :disabled="busy || !question || !choice || (extract && !file?.content)"
      >
        检索并预估费用
      </button>
    </form>
    <p role="alert" v-if="error">{{ error }}</p>
    <details v-if="recent.length && !waiting">
      <summary>本快照最近提问 · {{ recent.length }}</summary>
      <button class="option" v-for="r in recent" :key="r.id" @click="viewHistory(r.id)">
        {{ r.question }} · {{ r.status }}
      </button>
    </details>
    <template v-if="result">
      <details v-if="result.bot" open>
        <summary>机器人 {{ result.bot.name }} · v{{ result.bot.version }} · {{ result.bot.tone }}</summary>
        <p>{{ result.bot.duties }}</p>
        <p>{{ result.bot.prompt }}</p>
      </details>
      <section class="summary stack" v-if="result.status === 'preview'">
        <b>{{ local ? '本地推理' : '外部服务 · 请确认外发授权' }} · {{ choice?.endpoint }}</b>
        <p>
          预计输入 {{ result.estimate }} Token · 按输出 256 Token 估算 ¥{{ estimateCost }} · 本次预留 ¥{{
            Number(result.reserved)
          }}
        </p>
        <small
          >输出上限 512 Token · 可用预算约 ¥{{
            Number((Number(choice?.budget) - Number(choice?.held) - Number(choice?.spent)).toFixed(8))
          }}</small
        >
        <small
          >单价由管理员提供。预留按保守估算计算，最终费用以实际用量及服务商账单为准。报价有效至
          {{ new Date(result.expires).toLocaleTimeString() }}。</small
        >
        <p>确认后将问题、以下知识、片段及相对路径发送给所选服务。请先检查敏感信息。</p>
      </section>
      <div class="summary stack" v-else-if="result.status === 'done'">
        <h2>{{ quotedModel?.model ?? '历史模型' }} · 回答</h2>
        <p class="answer">{{ result.answer }}</p>
        <small
          >输入 {{ result.inputTokens ?? '未知' }} · 输出 {{ result.outputTokens ?? '未知' }} Token ·
          {{ result.cost === null ? '费用待核账' : '估算 ¥' + Number(result.cost) }}</small
        >
        <small>仅核验编号与来源。项目文档描述预期，不能证明代码已实现。请核对未展示的调用路径。</small>
      </div>
      <div v-else-if="waiting" class="row" role="status">
        {{ result.status === 'sending' ? '模型正在回答…' : '已排队，等待 Worker…'
        }}<button class="link" :disabled="busy" @click="run(poll)">刷新状态</button>
      </div>
      <p v-else role="alert">
        {{ result.failure }} ·
        {{
          result.status === 'unknown'
            ? '请求结果未知，预留额度已保留，切勿重复提交。'
            : '未获得完整回答，请核对配置与授权。'
        }}
      </p>
      <section v-if="result.result?.drafts?.length" class="stack">
        <article v-for="(d, i) in result.result.drafts" :key="i">
          <b
            >候选 · {{ d.source }} ·
            {{
              { module: '模块职责', business: '业务规则', style: '编码规范', architecture: '架构约束' }[
                d.kind
              ]
            }}</b
          >
          <p>{{ d.body }}</p>
          <button v-if="extract" class="secondary" @click="adopt(d)">带入审核</button
          ><small v-else>在知识库的提取记录中审核</small>
        </article>
      </section>
      <div class="stack refs" v-for="(k, i) in result.context?.knowledge" :key="k.id">
        <b>K{{ i + 1 }} · v{{ k.version }} · {{ commit.slice(0, 10) }}</b>
        <p>{{ k.body }}</p>
        <small v-if="k.channels?.length">命中 · {{ k.channels.join(' / ') }}</small>
        <MaterialLink
          v-if="k.materialId"
          :id="k.materialId"
          :path="k.path"
          :line="k.line"
          :api="api"
          @error="emit('error', $event)"
        />
        <button v-if="k.fileId && k.line" class="link" @click="emit('open', k.fileId, k.line, k.line)">
          {{ k.path }}:{{ k.line }}
        </button>
        <small v-if="result.status === 'done'"
          >{{ result.citations.includes('K' + (i + 1)) ? '模型引用' : '仅供参考' }} · {{ k.id }}</small
        >
      </div>
      <div class="stack refs" v-for="e in result.evidence" :key="e.id">
        <button class="link" :disabled="!!waiting" @click="emit('open', e.fileId, e.line, e.endLine)">
          {{ e.id }} · {{ e.path }}:{{ e.line }}–{{ e.endLine }} <Icon name="code" />
        </button>
        <small v-if="result.status === 'done'">{{
          result.citations.includes(e.id) ? '模型引用' : '仅供参考'
        }}</small>
        <pre>{{ e.excerpt }}</pre>
      </div>
      <button v-if="result.status === 'preview'" class="anx-btn primary" :disabled="busy" @click="send">
        {{ local ? '确认本地推理' : '确认外发并提问' }}
      </button>
    </template>
  </section>
</template>
<style scoped>
.ask .summary {
  gap: 8px;
}
summary {
  cursor: pointer;
}
.ask .option {
  width: 100%;
  margin-top: 6px;
}
.ask p,
.answer {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.refs {
  gap: 5px;
}
.refs pre {
  white-space: pre-wrap;
  padding: 12px;
  max-height: 200px;
  overflow: auto;
  overflow-wrap: anywhere;
}
[role='alert'] {
  color: var(--danger);
}
</style>
