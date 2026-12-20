<script setup lang="ts">
import { ref, computed, onMounted, onBeforeUnmount, watch } from 'vue'
import type {
  Bot,
  BotConfig,
  BotActivity,
  Portable,
  PlanPreview,
  GitHubStatus,
  Repository,
  EventRules,
} from '@merowl/contracts'
import { request, RequestError } from './session'
import { triggers, portable, splitTerms } from './bot-tools'
const props = defineProps<{
  base: string
  view: string
  bot?: Bot
  form: BotConfig
  repos: Repository[]
  callback: string
}>()
const emit = defineEmits<{ apply: [d: Portable]; error: [e: unknown] }>()
const api = props.base + '/bots/' + props.bot?.id
const busy = ref(false),
  message = ref(''),
  activity = ref<BotActivity>(),
  platform = ref<GitHubStatus>(),
  repo = ref(props.bot?.repoIds[0] ?? '')
const templates = ref<{ id: string; name: string; body: Portable }[]>([]),
  draft = ref<Portable>(),
  name = ref('')
const event = ref<EventRules['events'][number]>('issues.opened'),
  title = ref(''),
  labels = ref(''),
  branch = ref('main'),
  isDraft = ref(false),
  botActor = ref(false)
const revision = ref(props.bot?.version)
const plan = ref<PlanPreview>(),
  installation = ref(''),
  fullName = ref(''),
  auto = ref(true),
  filter = ref('all')
const attached = computed(() => props.repos.filter((r) => props.bot?.repoIds.includes(r.id)))
const label = (id: string) =>
  props.repos.find((r) => r.id === id)?.github?.fullName ??
  props.repos.find((r) => r.id === id)?.mountKey ??
  '不可用仓库'
const templatesPath = props.base + '/bot-templates'
const codes: Record<string, string> = {
  TEMPLATE_EXISTS: '同名模板已存在。',
  BOT_CHANGED: '仓库或机器人版本已改变，请刷新。',
  VALIDATION_FAILED: '请检查文件格式、字段长度及仓库名。',
  GITHUB_UNCONFIGURED: '尚未配置 GitHub App。',
}
let timer: number | undefined
async function run(fn: () => Promise<void>) {
  if (busy.value) return
  busy.value = true
  message.value = ''
  try {
    await fn()
  } catch (e) {
    if (e instanceof RequestError && [401, 403, 404].includes(e.status)) emit('error', e)
    else
      message.value =
        e instanceof RequestError
          ? (codes[e.code] ?? '操作失败，请核对配置后重试。')
          : '文件或响应无效，请核对后再试。'
  } finally {
    busy.value = false
  }
}
async function list() {
  templates.value = (await request<{ items: typeof templates.value }>(templatesPath)).items
}
async function status() {
  platform.value = await request<GitHubStatus>(api + '/github')
}
async function refresh() {
  activity.value = await request<BotActivity>(api + '/activity')
}
onMounted(() => {
  if (props.view === 'templates') void run(list)
  if (!props.bot) return
  if (props.view === 'github') void run(status)
  if (props.view === 'activity') {
    void run(refresh)
    timer = window.setInterval(() => {
      if (auto.value && !document.hidden && !busy.value) void run(refresh)
    }, 10000)
  }
})
onBeforeUnmount(() => clearInterval(timer))
watch([revision, repo, event, title, branch, labels, isDraft, botActor], () => (plan.value = undefined))
const template = computed(() => portable(props.form))
function storeTemplate() {
  void run(async () => {
    await request(templatesPath, 'POST', { name: name.value, body: template.value })
    await list()
    name.value = ''
    message.value = '已保存到空间模板库。'
  })
}
function remove(id: string) {
  if (!window.confirm('确认移除模板？已创建的机器人不会改变。')) return
  void run(async () => {
    await request(templatesPath + '/' + id, 'DELETE')
    await list()
  })
}
function hasSensitiveText(value: unknown) {
  return /(?:-----BEGIN [A-Z ]*PRIVATE KEY-----|github_pat_|gh[pousr]_|sk-[A-Za-z0-9_-]{16,}|bearer +[a-z0-9_-]{8,})/i.test(
    JSON.stringify(value),
  )
}
function download() {
  if (hasSensitiveText(template.value)) {
    message.value = '模板疑似包含凭证，请先清理自定义文本。'
    return
  }
  const link = document.createElement('a')
  link.href = URL.createObjectURL(
    new Blob([JSON.stringify(template.value, null, 2)], { type: 'application/json' }),
  )
  link.download = 'merowl.bot.json'
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 1000)
}
function upload(e: Event) {
  const input = e.target
  if (!(input instanceof HTMLInputElement)) return
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  draft.value = undefined
  void run(async () => {
    if (file.size > 65536) throw Error('SIZE')
    const data: unknown = JSON.parse(await file.text())
    if (hasSensitiveText(data)) throw Error('SENSITIVE')
    draft.value = await request<Portable>(templatesPath + '/validate', 'POST', data)
  })
}
const changed = computed(() => {
  const t = draft.value?.config
  if (!t) return []
  const fields = {
    role: '角色',
    avatar: '头像',
    tone: '风格',
    prompt: '提示词',
    duties: '职责',
    rules: '事件规则',
    ask: '问答',
    analysis: '分析',
    knowledge: '知识引用',
  }
  return (Object.keys(fields) as (keyof typeof fields)[])
    .filter((k) => JSON.stringify(t[k]) !== JSON.stringify(template.value.config[k]))
    .map((k) => fields[k])
})
function simulate() {
  plan.value = undefined
  void run(async () => {
    plan.value = await request<PlanPreview>(api + '/simulate', 'POST', {
      version: props.bot?.version,
      repoId: repo.value,
      revision: revision.value,
      delivery: crypto.randomUUID(),
      event: event.value,
      title: title.value,
      labels: splitTerms(labels.value),
      branch: branch.value,
      draft: isDraft.value,
      fromBot: botActor.value,
    })
  })
}
function connect() {
  void run(async () => {
    const { url } = await request<{ url: string }>(api + '/github/start', 'POST', {
      version: props.bot?.version,
      repoId: repo.value,
      fullName: fullName.value,
      installation: installation.value,
    })
    if (new URL(url).origin !== 'https://github.com') throw Error('URL')
    window.location.assign(url)
  })
}
function detach(id: string) {
  if (!window.confirm('仅解除 Merowl 本地关联，GitHub 上的安装和授权需在 GitHub 管理。')) return
  void run(async () => {
    await request(api + '/github/' + id, 'DELETE')
    await status()
  })
}
const states: Record<string, string> = {
  queued: '排队中',
  sending: '运行中',
  preview: '待确认',
  done: '已完成',
  unknown: '待核账',
  failed: '未完成',
}
const events = computed(
  () => activity.value?.events.filter((e) => filter.value === 'all' || filter.value === e.kind) ?? [],
)
const calls = computed(() => activity.value?.calls ?? [])
const selectedGrant = computed(() => platform.value?.grants.find((g) => g.repoId === repo.value))
</script>
<template>
  <section class="panel box stack bot-tools">
    <p v-if="message" role="status">{{ message }}</p>
    <template v-if="view === 'templates'">
      <h2>行为模板</h2>
      <small
        >使用当前编辑表单生成模板。只包含角色、头像、职责、语气、提示词、订阅条件与内部任务权限。自定义文字请先检查敏感内容。</small
      >
      <form class="row" @submit.prevent="storeTemplate">
        <input
          class="anx-input"
          v-model.trim="name"
          placeholder="模板名称"
          aria-label="模板名称"
          required
          maxlength="48"
        /><button class="secondary" :disabled="busy">保存为空间模板</button>
      </form>
      <div class="row">
        <button class="link" @click="download">导出 JSON</button
        ><label>导入模板 <input type="file" accept=".json" :disabled="busy" @change="upload" /></label>
      </div>
      <article v-for="t in templates" :key="t.id" class="row">
        <b>{{ t.name }}</b
        ><button class="link end" @click="draft = t.body">预览模板</button
        ><button class="link" @click="remove(t.id)">移除</button>
      </article>
      <template v-if="draft">
        <b>相对当前表单的变化 · {{ changed.join('、') || '无' }}</b>
        <pre>{{ JSON.stringify(draft.config, null, 2) }}</pre>
        <small
          >仅生成新草稿，会清空当前未保存编辑。默认停用且为观察模式，清空仓库、预算和模型，关闭远程与平台动作。</small
        >
        <button class="anx-btn primary" @click="emit('apply', draft)">应用到新草稿</button>
      </template>
    </template>
    <p v-else-if="!bot">请先创建或选中一个已保存的机器人。</p>
    <template v-else>
      <div class="row">
        <h2>{{ bot.name }}</h2>
        <small>已保存 v{{ bot.version }} · 平台写入关闭</small>
      </div>
      <template v-if="view !== 'activity'">
        <div class="choices">
          <button v-for="r in attached" :key="r.id" :aria-pressed="repo === r.id" @click="repo = r.id">
            {{ r.github?.fullName ?? r.mountKey }}
          </button>
        </div>
        <p v-if="!attached.length">请先绑定一个有权限的仓库。</p>
      </template>
      <template v-if="view === 'simulate'">
        <h3>模拟事件</h3>
        <small>只核对已保存的规则和动作意向，记录判断结果。不调用模型，不发布，不保存样例标题。</small>
        <form @submit.prevent="simulate" class="stack">
          <label
            >模拟配置版本<input
              class="anx-input"
              type="number"
              min="1"
              :max="bot.version"
              required
              v-model.number="revision"
          /></label>
          <small>可回放对应仓库当时已绑定的版本，仅比较规则。</small>
          <div class="row">
            <button
              type="button"
              class="secondary"
              v-for="(v, k) in triggers"
              :key="k"
              :aria-pressed="event === k"
              @click="event = k"
            >
              {{ v }}
            </button>
          </div>
          <label>样例标题<input class="anx-input" v-model="title" maxlength="256" /></label>
          <label>已有标签<input class="anx-input" v-model="labels" placeholder="用逗号分隔" /></label>
          <template v-if="event.startsWith('pull_request.')"
            ><label>目标分支<input class="anx-input" v-model="branch" maxlength="160" /></label
            ><label><input type="checkbox" v-model="isDraft" /> 草稿 PR</label></template
          >
          <label><input type="checkbox" v-model="botActor" /> 机器人触发</label>
          <button class="anx-btn primary" :disabled="busy || !repo">运行模拟</button>
        </form>
        <article v-if="plan" role="status">
          <h3>{{ plan.matched ? '规则命中' : '已过滤' }} · {{ plan.task }}</h3>
          <p v-for="r in plan.reasons" :key="r">{{ r }}</p>
          <p>评论 · {{ plan.comment }}　标签 · {{ plan.label }}</p>
          <p v-if="plan.reply">拟回复 · {{ plan.reply }}</p>
          <p v-if="plan.suggestedLabel">拟添加 · {{ plan.suggestedLabel }}</p>
          <small>未生成分析结论或真实动作，模型费用 ¥0。</small>
        </article>
      </template>

      <template v-if="view === 'activity'">
        <div class="row">
          <h3>运行监控</h3>
          <label class="end"><input type="checkbox" v-model="auto" /> 每 10 秒刷新</label
          ><button class="link" :disabled="busy" @click="run(refresh)">刷新记录</button>
        </div>
        <small>仅统计最近 80 条事件和 80 条模型任务。模拟、GitHub 规则判断与实际模型调用分开记录。</small>
        <div class="row counters">
          <b>预览 {{ calls.filter((c) => c.status === 'preview').length }}</b>
          <b>待执行 {{ calls.filter((c) => ['queued', 'sending'].includes(c.status)).length }}</b>
          <b>已完成 {{ calls.filter((c) => c.status === 'done').length }}</b>
          <b>异常 {{ calls.filter((c) => ['unknown', 'failed'].includes(c.status)).length }}</b>
        </div>
        <div class="row">
          <button
            v-for="(v, k) in { all: '全部', simulation: '模拟', github: 'GitHub', calls: '模型任务' }"
            :key="k"
            class="secondary"
            :aria-pressed="filter === k"
            @click="filter = k"
          >
            {{ v }}
          </button>
        </div>
        <template v-if="filter !== 'calls'">
          <h3>事件记录 · {{ events.length }}</h3>
          <article v-for="e in events" :key="e.id">
            <b
              >{{ e.kind === 'github' ? 'GitHub' : '模拟' }} · {{ e.event }} ·
              {{ e.plan.matched ? '命中' : '过滤' }}</b
            >
            <small
              >{{ label(e.repoId) }} · v{{ e.version }} · {{ new Date(e.createdAt).toLocaleString() }}</small
            >
            <p>{{ e.plan.reasons.join('、') || '评论 · ' + e.plan.comment + '　标签 · ' + e.plan.label }}</p>
          </article>
        </template>
        <template v-if="['all', 'calls'].includes(filter)">
          <h3>模型任务 · {{ calls.length }}</h3>
          <article v-for="c in calls" :key="c.id">
            <b
              >{{ c.phase === 'plan' ? '分析初筛' : c.phase === 'report' ? '分析复核' : '问答' }} ·
              {{ states[c.status] }} · {{ c.model }}</b
            >
            <small
              >{{ label(c.repoId) }} · v{{ c.version }} · {{ new Date(c.createdAt).toLocaleString() }}</small
            >
            <p>
              {{ c.tokens ?? '—' }} Token · {{ c.cost === null ? '未结算' : '¥' + Number(c.cost) }}
              {{ c.failure }} · {{ c.duration === null ? '耗时未知' : c.duration + ' ms' }}
            </p>
          </article>
        </template>
      </template>
      <template v-if="view === 'github' && platform">
        <h3>GitHub App 授权</h3>
        <p v-if="callback">
          {{
            callback === 'verified'
              ? '已验证安装与仓库管理权限。'
              : callback === 'denied'
                ? '已取消授权。'
                : '验证未完成，请核对安装范围、管理员身份和回调配置。'
          }}
        </p>
        <small
          >仅验证用户、应用安装和仓库管理权限，不保存用户令牌。已验证的安装可接收只读事件，尚不自动调用模型。</small
        >
        <div class="row">
          <b>{{ platform.configured ? '已配置授权入口' : '待配置授权入口' }}</b
          ><b>{{ platform.webhook ? '已配置验签路径' : '未配置 Webhook 密钥' }}</b>
        </div>
        <small>回调地址</small><code>{{ platform.callback }}</code> <small>Webhook 地址</small
        ><code>{{ platform.callback.replace('/callback', '/webhook') }}</code>
        <p v-if="!platform.configured">
          请先由部署者配置 App ID、Slug、Client ID 及客户端密钥文件。密钥只能在服务端配置。
        </p>
        <a v-if="platform.installUrl" :href="platform.installUrl" target="_blank" rel="noopener noreferrer"
          >在 GitHub 安装应用或调整范围 ↗</a
        >
        <article v-if="selectedGrant">
          <b>{{ selectedGrant.fullName }}</b>
          <p>
            安装 {{ selectedGrant.installation }} · 核验于
            {{ new Date(selectedGrant.checkedAt).toLocaleString() }}
          </p>
          <p v-for="(v, k) in selectedGrant.permissions" :key="k">{{ k }} · {{ v }}</p>
          <button class="secondary" @click="detach(selectedGrant.id)" :disabled="busy">解除本地关联</button>
        </article>
        <form v-else class="stack" @submit.prevent="connect">
          <label
            >GitHub 仓库<input
              class="anx-input"
              v-model.trim="fullName"
              required
              placeholder="owner/repository"
          /></label>
          <label
            >安装 ID<input
              class="anx-input"
              v-model.trim="installation"
              required
              placeholder="安装设置地址末尾的数字"
          /></label>
          <small>授权前请保存机器人配置。将前往 GitHub 核验当前选择的仓库，返回后需重新检查事件设置。</small>
          <button class="anx-btn primary" :disabled="busy || !platform.configured || !repo">
            前往 GitHub 授权
          </button>
        </form>
      </template>
    </template>
  </section>
</template>
<style scoped>
.bot-tools {
  min-width: 0;
  overflow-wrap: anywhere;
}
.row {
  flex-wrap: wrap;
}
form.row input {
  flex: 1;
  min-width: min(150px, 100%);
}
input,
button {
  max-width: 100%;
}
button[aria-pressed='true'],
a {
  color: var(--purple-text);
  border-color: currentColor;
}
article {
  border-top: 1px solid var(--border);
  padding-top: 12px;
}
small {
  display: block;
}
pre,
code {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  max-height: 260px;
  overflow: auto;
}
.counters {
  justify-content: space-around;
  background: var(--surface-2);
  padding: 14px;
  border-radius: 10px;
}
</style>
