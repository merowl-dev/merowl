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
import { confirmDialog } from './design/vue/overlay/manager'
import AlertBox from './design/vue/ui/AlertBox.vue'
import Badge from './design/vue/ui/Badge.vue'
import EmptyState from './design/vue/ui/EmptyState.vue'
import Icon from './design/vue/ui/Icon.vue'
import SegmentedControl from './design/vue/ui/SegmentedControl.vue'
import StatCard from './design/vue/ui/StatCard.vue'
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
  messageTone = ref<'ok' | 'warn' | 'danger'>('ok'),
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
const filterOptions = [
  { value: 'all', label: '全部' },
  { value: 'simulation', label: '模拟' },
  { value: 'github', label: 'GitHub' },
  { value: 'calls', label: '模型任务' },
]
function setFilter(value: string) {
  if (filterOptions.some((o) => o.value === value)) filter.value = value
}
function setEvent(value: string) {
  if (value in triggers) event.value = value as EventRules['events'][number]
}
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
  messageTone.value = 'ok'
  try {
    await fn()
  } catch (e) {
    messageTone.value = 'danger'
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
    messageTone.value = 'ok'
    message.value = '已保存到空间模板库。'
  })
}
function remove(id: string) {
  confirmDialog({
    title: '移除空间模板？',
    desc: '确认移除模板？已创建的机器人不会改变。',
    tone: 'danger',
    confirmText: '移除模板',
    onConfirm: ({ close }) => {
      close()
      void run(async () => {
        await request(templatesPath + '/' + id, 'DELETE')
        await list()
      })
    },
  })
}
function hasSensitiveText(value: unknown) {
  return /(?:-----BEGIN [A-Z ]*PRIVATE KEY-----|github_pat_|gh[pousr]_|sk-[A-Za-z0-9_-]{16,}|bearer +[a-z0-9_-]{8,})/i.test(
    JSON.stringify(value),
  )
}
function download() {
  if (hasSensitiveText(template.value)) {
    messageTone.value = 'warn'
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
  confirmDialog({
    title: '解除本地关联？',
    desc: '仅解除 Merowl 本地关联，GitHub 上的安装和授权需在 GitHub 管理。',
    tone: 'danger',
    confirmText: '解除关联',
    onConfirm: ({ close }) => {
      close()
      void run(async () => {
        await request(api + '/github/' + id, 'DELETE')
        await status()
      })
    },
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
const stateTones: Record<string, string> = {
  queued: 'neutral',
  sending: 'brand',
  preview: 'warn',
  done: 'ok',
  unknown: 'warn',
  failed: 'danger',
}
const events = computed(
  () => activity.value?.events.filter((e) => filter.value === 'all' || filter.value === e.kind) ?? [],
)
const calls = computed(() => activity.value?.calls ?? [])
const selectedGrant = computed(() => platform.value?.grants.find((g) => g.repoId === repo.value))
const callbackNotice = computed(() => {
  if (props.callback === 'verified') return { tone: 'ok' as const, text: '已验证安装与仓库管理权限。' }
  if (props.callback === 'denied') return { tone: 'warn' as const, text: '已取消授权。' }
  return { tone: 'danger' as const, text: '验证未完成，请核对安装范围、管理员身份和回调配置。' }
})
</script>
<template>
  <section class="anx-panel bot-tools">
    <div class="anx-panel__body anx-stack-4">
      <div v-if="message" role="status">
        <AlertBox :tone="messageTone" :text="message" />
      </div>
      <template v-if="view === 'templates'">
        <div class="anx-stack-2">
          <h2 class="anx-t-h2">行为模板</h2>
          <p class="anx-t-muted anx-t-sm">
            使用当前编辑表单生成模板。只包含角色、头像、职责、语气、提示词、订阅条件与内部任务权限。自定义文字请先检查敏感内容。
          </p>
        </div>
        <form class="template-form" @submit.prevent="storeTemplate">
          <input
            class="anx-input"
            v-model.trim="name"
            placeholder="模板名称"
            aria-label="模板名称"
            required
            maxlength="48"
          />
          <button type="submit" class="anx-btn anx-btn--primary" :disabled="busy">保存为空间模板</button>
        </form>
        <div class="anx-row-2 anx-wrap">
          <button type="button" class="anx-btn anx-btn--quiet anx-btn--sm" @click="download">
            导出 JSON
          </button>
          <label class="anx-btn anx-btn--ghost anx-btn--sm file-btn" :class="{ 'file-btn--disabled': busy }">
            <Icon name="file" :size="14" /> 导入模板
            <input
              class="file-input"
              type="file"
              accept=".json"
              :disabled="busy"
              aria-label="导入模板文件"
              @change="upload"
            />
          </label>
        </div>
        <div v-for="t in templates" :key="t.id" class="anx-row-2 anx-wrap item">
          <b>{{ t.name }}</b>
          <div class="anx-row-2 anx-wrap anx-push">
            <button
              type="button"
              class="anx-btn anx-btn--quiet anx-btn--sm"
              @click="draft = t.body"
            >
              预览模板
            </button>
            <button type="button" class="anx-btn anx-btn--quiet anx-btn--sm" @click="remove(t.id)">
              移除
            </button>
          </div>
        </div>
        <div v-if="draft" class="anx-stack-3">
          <b class="anx-t-sm">相对当前表单的变化 · {{ changed.join('、') || '无' }}</b>
          <pre class="anx-code anx-code--wrap code-scroll">{{ JSON.stringify(draft.config, null, 2) }}</pre>
          <p class="anx-t-muted anx-t-xs">
            仅生成新草稿，会清空当前未保存编辑。默认停用且为观察模式，清空仓库、预算和模型，关闭远程与平台动作。
          </p>
          <div>
            <button type="button" class="anx-btn anx-btn--primary" @click="emit('apply', draft)">
              应用到新草稿
            </button>
          </div>
        </div>
      </template>
      <EmptyState
        v-else-if="!bot"
        title="未选择机器人"
        text="请先创建或选中一个已保存的机器人。"
      />
      <template v-else>
        <div class="anx-row-2 anx-wrap">
          <h2 class="anx-t-h2">{{ bot.name }}</h2>
          <span class="anx-t-xs anx-t-muted">已保存 v{{ bot.version }} · 平台写入关闭</span>
        </div>
        <template v-if="view !== 'activity'">
          <div class="anx-row-2 anx-wrap">
            <button
              type="button"
              v-for="r in attached"
              :key="r.id"
              class="anx-btn anx-btn--sm choice-btn"
              :class="repo === r.id ? 'anx-btn--primary' : 'anx-btn--ghost'"
              :aria-pressed="repo === r.id"
              @click="repo = r.id"
            >
              {{ r.github?.fullName ?? r.mountKey }}
            </button>
          </div>
          <p v-if="!attached.length" class="anx-t-muted anx-t-sm">请先绑定一个有权限的仓库。</p>
        </template>
        <template v-if="view === 'simulate'">
          <div class="anx-stack-2">
            <h3 class="anx-t-h3">模拟事件</h3>
            <p class="anx-t-muted anx-t-sm">
              只核对已保存的规则和动作意向，记录判断结果。不调用模型，不发布，不保存样例标题。
            </p>
          </div>
          <form @submit.prevent="simulate" class="anx-stack-4">
            <div class="anx-stack-2">
              <div class="anx-field">
                <label class="anx-field__label" for="sim-revision">模拟配置版本</label>
                <input
                  id="sim-revision"
                  class="anx-input"
                  type="number"
                  min="1"
                  :max="bot.version"
                  required
                  v-model.number="revision"
                />
              </div>
              <p class="anx-t-muted anx-t-xs">可回放对应仓库当时已绑定的版本，仅比较规则。</p>
            </div>
            <div class="anx-stack-2">
              <span class="anx-field__label">事件类型</span>
              <div class="anx-row-2 anx-wrap">
                <button
                  type="button"
                  class="anx-btn anx-btn--sm"
                  :class="event === k ? 'anx-btn--primary' : 'anx-btn--ghost'"
                  v-for="(v, k) in triggers"
                  :key="k"
                  :aria-pressed="event === k"
                  @click="setEvent(k)"
                >
                  {{ v }}
                </button>
              </div>
            </div>
            <div class="anx-field">
              <label class="anx-field__label" for="sim-title">样例标题</label>
              <input id="sim-title" class="anx-input" v-model="title" maxlength="256" />
            </div>
            <div class="anx-field">
              <label class="anx-field__label" for="sim-labels">已有标签</label>
              <input id="sim-labels" class="anx-input" v-model="labels" placeholder="用逗号分隔" />
            </div>
            <template v-if="event.startsWith('pull_request.')">
              <div class="anx-field">
                <label class="anx-field__label" for="sim-branch">目标分支</label>
                <input id="sim-branch" class="anx-input" v-model="branch" maxlength="160" />
              </div>
              <label class="anx-checkline">
                <input type="checkbox" v-model="isDraft" />
                <span class="anx-checkline__text">草稿 PR</span>
              </label>
            </template>
            <label class="anx-checkline">
              <input type="checkbox" v-model="botActor" />
              <span class="anx-checkline__text">机器人触发</span>
            </label>
            <div>
              <button type="submit" class="anx-btn anx-btn--primary" :disabled="busy || !repo">
                <span v-if="busy" class="anx-btn__spinner" aria-hidden="true"></span>
                运行模拟
              </button>
            </div>
          </form>
          <div v-if="plan" class="anx-alert anx-alert--info" role="status">
            <Icon name="info" :size="18" />
            <div class="anx-alert__body anx-stack-2">
              <p class="anx-alert__title">{{ plan.matched ? '规则命中' : '已过滤' }} · {{ plan.task }}</p>
              <p class="anx-alert__text" v-for="r in plan.reasons" :key="r">{{ r }}</p>
              <p class="anx-alert__text">评论 · {{ plan.comment }}　标签 · {{ plan.label }}</p>
              <p v-if="plan.reply" class="anx-alert__text">拟回复 · {{ plan.reply }}</p>
              <p v-if="plan.suggestedLabel" class="anx-alert__text">
                拟添加 · {{ plan.suggestedLabel }}
              </p>
              <p class="anx-alert__text">未生成分析结论或真实动作，模型费用 ¥0。</p>
            </div>
          </div>
        </template>

        <template v-if="view === 'activity'">
          <div class="anx-row-2 anx-wrap">
            <h3 class="anx-t-h3">运行监控</h3>
            <div class="anx-row-2 anx-wrap anx-push">
              <label class="anx-switch">
                <input type="checkbox" v-model="auto" />
                <span class="anx-switch__track" aria-hidden="true"></span>
                <span class="anx-t-sm">每 10 秒刷新</span>
              </label>
              <button
                type="button"
                class="anx-btn anx-btn--quiet anx-btn--sm"
                :disabled="busy"
                @click="run(refresh)"
              >
                刷新记录
              </button>
            </div>
          </div>
          <p class="anx-t-muted anx-t-sm">
            仅统计最近 80 条事件和 80 条模型任务。模拟、GitHub 规则判断与实际模型调用分开记录。
          </p>
          <div class="anx-grid-4">
            <StatCard label="预览" :value="String(calls.filter((c) => c.status === 'preview').length)" />
            <StatCard
              label="待执行"
              :value="String(calls.filter((c) => ['queued', 'sending'].includes(c.status)).length)"
            />
            <StatCard label="已完成" :value="String(calls.filter((c) => c.status === 'done').length)" />
            <StatCard
              label="异常"
              :value="String(calls.filter((c) => ['unknown', 'failed'].includes(c.status)).length)"
            />
          </div>
          <div>
            <SegmentedControl :model-value="filter" :options="filterOptions" @update:model-value="setFilter" />
          </div>
          <template v-if="filter !== 'calls'">
            <h3 class="anx-t-h3">事件记录 · {{ events.length }}</h3>
            <p v-if="!events.length" class="anx-t-muted anx-t-sm">暂无事件记录。</p>
            <article v-for="e in events" :key="e.id" class="anx-stack-2 item">
              <div class="anx-row-2 anx-wrap">
                <b class="anx-t-sm">
                  {{ e.kind === 'github' ? 'GitHub' : '模拟' }} · {{ e.event }}
                </b>
                <Badge
                  :text="e.plan.matched ? '命中' : '过滤'"
                  :tone="e.plan.matched ? 'ok' : 'neutral'"
                />
              </div>
              <small class="anx-t-xs anx-t-muted">
                {{ label(e.repoId) }} · v{{ e.version }} · {{ new Date(e.createdAt).toLocaleString() }}
              </small>
              <p class="anx-t-sm">
                {{ e.plan.reasons.join('、') || '评论 · ' + e.plan.comment + '　标签 · ' + e.plan.label }}
              </p>
            </article>
          </template>
          <template v-if="['all', 'calls'].includes(filter)">
            <h3 class="anx-t-h3">模型任务 · {{ calls.length }}</h3>
            <p v-if="!calls.length" class="anx-t-muted anx-t-sm">暂无模型任务。</p>
            <article v-for="c in calls" :key="c.id" class="anx-stack-2 item">
              <div class="anx-row-2 anx-wrap">
                <b class="anx-t-sm">
                  {{ c.phase === 'plan' ? '分析初筛' : c.phase === 'report' ? '分析复核' : '问答' }} ·
                  {{ c.model }}
                </b>
                <Badge :text="states[c.status] ?? c.status" :tone="stateTones[c.status] ?? 'neutral'" />
              </div>
              <small class="anx-t-xs anx-t-muted">
                {{ label(c.repoId) }} · v{{ c.version }} · {{ new Date(c.createdAt).toLocaleString() }}
              </small>
              <p class="anx-t-sm">
                {{ c.tokens ?? '—' }} Token · {{ c.cost === null ? '未结算' : '¥' + Number(c.cost) }}
                {{ c.failure }} · {{ c.duration === null ? '耗时未知' : c.duration + ' ms' }}
              </p>
            </article>
          </template>
        </template>
        <template v-if="view === 'github' && platform">
          <div class="anx-stack-2">
            <h3 class="anx-t-h3">GitHub App 授权</h3>
            <AlertBox
              v-if="callback"
              :tone="callbackNotice.tone"
              :text="callbackNotice.text"
            />
            <p class="anx-t-muted anx-t-sm">
              仅验证用户、应用安装和仓库管理权限，不保存用户令牌。已验证的安装可接收只读事件，尚不自动调用模型。
            </p>
          </div>
          <div class="anx-row-2 anx-wrap">
            <Badge
              :text="platform.configured ? '已配置授权入口' : '待配置授权入口'"
              :tone="platform.configured ? 'ok' : 'warn'"
            />
            <Badge
              :text="platform.webhook ? '已配置验签路径' : '未配置 Webhook 密钥'"
              :tone="platform.webhook ? 'ok' : 'warn'"
            />
          </div>
          <div class="anx-stack-2">
            <span class="anx-field__label">回调地址</span>
            <code class="anx-code anx-code--wrap">{{ platform.callback }}</code>
            <span class="anx-field__label">Webhook 地址</span>
            <code class="anx-code anx-code--wrap">{{ platform.callback.replace('/callback', '/webhook') }}</code>
          </div>
          <AlertBox
            v-if="!platform.configured"
            tone="warn"
            text="请先由部署者配置 App ID、Slug、Client ID 及客户端密钥文件。密钥只能在服务端配置。"
          />
          <div v-if="platform.installUrl">
            <a
              class="anx-btn anx-btn--ghost anx-btn--sm"
              :href="platform.installUrl"
              target="_blank"
              rel="noopener noreferrer"
            >
              在 GitHub 安装应用或调整范围 <Icon name="external" :size="14" />
            </a>
          </div>
          <article v-if="selectedGrant" class="anx-stack-3 item">
            <b>{{ selectedGrant.fullName }}</b>
            <p class="anx-t-sm anx-t-muted">
              安装 {{ selectedGrant.installation }} · 核验于
              {{ new Date(selectedGrant.checkedAt).toLocaleString() }}
            </p>
            <p v-for="(v, k) in selectedGrant.permissions" :key="k" class="anx-t-sm">
              {{ k }} · {{ v }}
            </p>
            <div>
              <button
                type="button"
                class="anx-btn anx-btn--danger-quiet anx-btn--sm"
                @click="detach(selectedGrant.id)"
                :disabled="busy"
              >
                解除本地关联
              </button>
            </div>
          </article>
          <form v-else class="anx-stack-4" @submit.prevent="connect">
            <div class="anx-field">
              <label class="anx-field__label" for="gh-full-name">GitHub 仓库</label>
              <input
                id="gh-full-name"
                class="anx-input"
                v-model.trim="fullName"
                required
                placeholder="owner/repository"
              />
            </div>
            <div class="anx-field">
              <label class="anx-field__label" for="gh-installation">安装 ID</label>
              <input
                id="gh-installation"
                class="anx-input"
                v-model.trim="installation"
                required
                placeholder="安装设置地址末尾的数字"
              />
            </div>
            <p class="anx-t-muted anx-t-xs">
              授权前请保存机器人配置。将前往 GitHub 核验当前选择的仓库，返回后需重新检查事件设置。
            </p>
            <div>
              <button
                type="submit"
                class="anx-btn anx-btn--primary"
                :disabled="busy || !platform.configured || !repo"
              >
                <span v-if="busy" class="anx-btn__spinner" aria-hidden="true"></span>
                前往 GitHub 授权
              </button>
            </div>
          </form>
        </template>
      </template>
    </div>
  </section>
</template>
<style scoped>
.bot-tools {
  min-width: 0;
  overflow-wrap: anywhere;
}
.template-form {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
}
.template-form .anx-input {
  flex: 1;
  min-width: min(180px, 100%);
}
.file-btn {
  position: relative;
  overflow: hidden;
}
.file-btn:focus-within {
  outline: 2px solid var(--focus);
  outline-offset: 2px;
}
.file-btn--disabled {
  opacity: 0.5;
  pointer-events: none;
}
.file-input {
  position: absolute;
  width: 1px;
  height: 1px;
  opacity: 0;
  overflow: hidden;
}
.item {
  border-top: 1px solid var(--border);
  padding-top: 12px;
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
.code-scroll {
  max-height: 280px;
  overflow: auto;
}
</style>
