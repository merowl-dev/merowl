<script setup lang="ts">
import { ref, computed, onMounted } from 'vue'
import type { Bot, BotConfig, Catalog, PromptRevision } from '@merowl/contracts'
import { request, RequestError } from './session'
import { choicesFor, type ModelList } from './model-routing'
import { toast } from './design/vue/overlay/toast'
import BotTools from './BotTools.vue'
import { triggers, applyTemplate, splitTerms } from './bot-tools'
import type { Portable, EventRules } from '@merowl/contracts'
import Icon from './design/vue/ui/Icon.vue'
const props = defineProps<{ space: string }>()
const emit = defineEmits<{ error: [e: unknown] }>()
const [, callbackId, callback = ''] = location.hash.split('/')
const tool = ref<'config' | 'templates' | 'simulate' | 'activity' | 'github'>(
  location.hash.startsWith('#bots/') ? 'github' : 'config',
)
const tools = {
  config: '配置管理',
  templates: '模板与迁移',
  simulate: '事件模拟',
  activity: '运行监控',
  github: 'GitHub App',
}
const ruleFields = {
  includeLabels: '允许标签',
  excludeLabels: '排除标签',
  keywords: '标题关键词',
  branches: 'PR 目标分支',
}
function assign(key: keyof typeof ruleFields, e: Event) {
  if (e.target instanceof HTMLInputElement) form.value.rules[key] = splitTerms(e.target.value)
}
function apply(d: Portable) {
  select()
  form.value = applyTemplate(d, initial())
  tool.value = 'config'
  toast('已创建停用草稿，请填写名称、仓库和模型')
}
const base = 'workspaces/' + props.space
const items = ref<Bot[]>([]),
  catalog = ref<Catalog>(),
  services = ref<ModelList>(),
  history = ref<PromptRevision[]>([]),
  busy = ref(false),
  error = ref('')
const editId = ref(''),
  version = ref(0),
  tab = ref<'identity' | 'scope' | 'instructions' | 'safety' | 'events'>('identity')
const roles = {
  maintainer: '全能维护',
  issue: 'Issue 定位',
  review: '代码审查',
  knowledge: '知识助手',
  custom: '自定义',
}
const duties = {
  maintainer: '结合项目知识回答代码问题，排查缺陷并给出可验证的修复建议。',
  issue: '定位问题根因，列出证据、影响范围和缺失信息。',
  review: '检查变更风险、边界条件与回归测试覆盖。',
  knowledge: '解释模块职责、业务规则和代码实现的差异。',
  custom: '',
}
const modes = { observe: '观察模式', assist: '人工审批', auto: '授权自动' }
const actions = ['comment', 'label'] as const
const tones: BotConfig['tone'][] = ['专业', '简洁', '友好', '教学']
const avatars = { owl: '猫头鹰', code: '代码', shield: '守护', book: '知识', zap: '闪电' }
const tasks = {
  ask: '代码问答',
  analysis: '问题分析',
  knowledge: '引用已确认知识',
  remote: '允许远程模型',
  comment: '评论意向',
  label: '标签意向',
}
const tabs = {
  events: '触发规则',
  identity: '身份与职责',
  scope: '仓库与模型',
  instructions: '提示词',
  safety: '模式与权限',
}
function initial(): BotConfig {
  return {
    name: '',
    rules: {
      events: [],
      includeLabels: [],
      excludeLabels: [],
      keywords: [],
      branches: [],
      ignoreDrafts: true,
    },
    avatar: 'owl',
    role: 'maintainer',
    duties: duties.maintainer,
    prompt: '先说明结论与依据，再列出尚需核对的信息。',
    tone: '专业',
    mode: 'observe',
    enabled: true,
    modelId: '',
    budget: 0,
    repoIds: [],
    permissions: { ask: true, analysis: true, knowledge: true, remote: false, comment: false, label: false },
  }
}
const form = ref(initial())
const current = computed(() => items.value.find((b) => b.id === editId.value))
const activeRepos = computed(() => catalog.value?.items.filter((r) => r.status === 'active') ?? [])
const owner = (id: string) => items.value.find((b) => b.id !== editId.value && b.repoIds.includes(id))
const model = computed(() => services.value?.items.find((m) => m.id === form.value.modelId))
const external = computed(
  () =>
    model.value && services.value?.endpoints.find((e) => e.url === model.value?.endpoint)?.local === false,
)
const warnings = computed(() => {
  const d = form.value,
    list: string[] = []
  if (!d.name.trim() || !d.duties.trim()) list.push('请填写名称与职责。')
  if (!d.modelId) list.push('请在「仓库与模型」选择模型。')
  if (!d.repoIds.length) list.push('尚未绑定仓库，保存后暂时不能运行。')
  if (!d.permissions.ask && !d.permissions.analysis) list.push('未授权读取代码的任务。')
  if (external.value && !d.permissions.remote) list.push('远程模型已被权限策略阻止。')
  if (services.value)
    for (const id of d.repoIds)
      for (const t of ['ask', 'analysis'] as const) {
        if (
          d.permissions[t] &&
          !choicesFor(services.value, base + '/repositories/' + id, t).some((m) => m.id === d.modelId)
        )
          list.push(
            (activeRepos.value.find((r) => r.id === id)?.github?.fullName ??
              activeRepos.value.find((r) => r.id === id)?.mountKey ??
              '仓库') +
              ' · ' +
              tasks[t] +
              ' 不可运行，请核对仓库强制绑定、模型与凭证。',
          )
      }
  return list
})
function chooseRole(role: BotConfig['role']) {
  const f = form.value
  if (f.duties === duties[f.role] || !f.duties) f.duties = duties[role]
  f.role = role
  f.permissions.ask = role !== 'issue' && role !== 'review'
  f.permissions.analysis = role !== 'knowledge'
}
function applyBlank() {
  select()
  tool.value = 'config'
}
function select(b?: Bot) {
  error.value = ''
  editId.value = b?.id ?? ''
  version.value = b?.version ?? 0
  tab.value = 'identity'
  history.value = []
  if (!b) {
    form.value = initial()
    return
  }
  const { name, role, avatar, duties, prompt, tone, mode, enabled, modelId, budget, repoIds, permissions } = b
  form.value = {
    rules: b.rules ? { ...b.rules, events: [...b.rules.events] } : initial().rules,
    name,
    role,
    avatar,
    duties,
    prompt,
    tone,
    mode,
    enabled,
    modelId,
    budget,
    repoIds: [...repoIds],
    permissions: { ...permissions },
  }
}
const messages: Record<string, string> = {
  BOT_EXISTS: '同名机器人已存在。',
  BOT_BOUND: '仓库已有主机器人，请先解除原绑定。',
  VERSION_MISMATCH: '配置已更新，请刷新后重新核对。',
  BUDGET_CHANGED: '预算不能低于已用和预留之和。',
  MODEL_DISABLED: '模型或凭证不可用。',
  BOT_OBSERVE_FIRST: '创建或新增仓库绑定时请先切换为观察模式。',
  VALIDATION_FAILED: '请核对各项必填内容、长度和预算精度。',
}
async function run(fn: () => Promise<void>) {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    await fn()
  } catch (e) {
    if (e instanceof RequestError && [401, 403, 404].includes(e.status)) emit('error', e)
    else
      error.value =
        e instanceof RequestError
          ? (messages[e.code] ?? '请求未完成，请刷新重试。')
          : '连接失败，请刷新核对。'
  } finally {
    busy.value = false
  }
}
async function load(id = editId.value) {
  const [bots, repos, models] = await Promise.all([
    request<{ items: Bot[] }>(base + '/bots'),
    request<Catalog>(base + '/repositories'),
    request<ModelList>(base + '/models'),
  ])
  items.value = bots.items
  catalog.value = repos
  services.value = models
  select(items.value.find((b) => b.id === id) ?? items.value[0])
}
function save() {
  void run(async () => {
    const ref = await request<{ id: string }>(
      base + '/bots' + (editId.value ? '/' + editId.value : ''),
      editId.value ? 'PATCH' : 'POST',
      { ...form.value, version: editId.value ? version.value : undefined },
    )
    await load(ref.id)
    toast('机器人配置已保存')
  })
}
function revisions() {
  void run(async () => {
    history.value = (
      await request<{ items: PromptRevision[] }>(base + '/bots/' + editId.value + '/history')
    ).items
  })
}
function restore(r: PromptRevision) {
  Object.assign(form.value, { duties: r.duties, role: r.role, tone: r.tone, prompt: r.prompt })
  toast('已带入旧版提示与职责，保存后生效')
}
onMounted(() => run(() => load(callbackId ?? '')))
</script>
<template>
  <div class="stack">
    <div class="row tooltabs">
      <button
        class="secondary"
        v-for="(label, key) in tools"
        :key="key"
        :aria-pressed="tool === key"
        @click="tool = key"
      >
        {{ label }}
      </button>
    </div>
    <div class="botspace">
      <section class="panel box stack roster">
        <div class="row">
          <h2>机器人 · {{ items.length }}</h2>
          <button aria-label="刷新机器人" class="icon end" :disabled="busy" @click="run(() => load())">
            <Icon name="refresh" />
          </button>
        </div>
        <button class="anx-btn primary" :disabled="busy" @click="applyBlank">
          <Icon name="plus" /> 新建机器人
        </button>
        <small v-if="!items.length">创建后，在绑定仓库的代码问答或问题分析中选择机器人。</small>
        <button
          v-for="b in items"
          :key="b.id"
          class="option botrow"
          :aria-pressed="editId === b.id"
          :disabled="busy"
          @click="select(b)"
        >
          <span class="portrait"
            ><img v-if="b.avatar === 'owl'" src="/favicon.svg" alt="" /><Icon v-else :name="b.avatar"
          /></span>
          <span
            ><b>{{ b.name }}</b
            ><small>{{ b.enabled ? modes[b.mode] : '已停用' }} · {{ b.repoIds.length }} 个仓库</small></span
          >
        </button>
      </section>
      <div class="panel box" v-if="!services" role="status">{{ error || '正在读取机器人、仓库与模型…' }}</div>
      <BotTools
        v-else-if="tool !== 'config'"
        :key="tool + editId + version"
        :view="tool"
        :bot="current"
        :callback="callbackId === editId ? callback : ''"
        :form="form"
        :repos="activeRepos"
        :base="base"
        @apply="apply"
        @error="emit('error', $event)"
      />
      <form v-else class="panel box stack" @submit.prevent="save">
        <div class="row">
          <span class="portrait"
            ><img v-if="form.avatar === 'owl'" src="/favicon.svg" alt="" /><Icon v-else :name="form.avatar"
          /></span>
          <h2>{{ form.name || '新建机器人' }}</h2>
          <span class="badge">{{ modes[form.mode] }}</span
          ><small v-if="current">v{{ current.version }}</small>
          <label class="end"><input type="checkbox" v-model="form.enabled" /> 启用</label>
        </div>
        <small v-if="current"
          >已调用 {{ current.calls }} 次 · 已用 ¥{{ Number(current.used) }} · 预留 ¥{{
            Number(current.held)
          }}
          · 累计上限 ¥{{ current.budget }}</small
        >
        <div class="row tabs">
          <button
            type="button"
            class="secondary"
            v-for="(label, k) in tabs"
            :key="k"
            :aria-pressed="tab === k"
            @click="tab = k"
          >
            {{ label }}
          </button>
        </div>
        <div v-if="tab === 'events'" class="stack">
          <h3>事件订阅</h3>
          <small>默认不订阅。排除标签优先；允许标签或标题关键词各自匹配任一项。机器人事件始终过滤。</small>
          <div class="row">
            <label v-for="(title, k) in triggers" :key="k"
              ><input type="checkbox" v-model="form.rules.events" :value="k" /> {{ title }}</label
            >
          </div>
          <label v-for="(title, k) in ruleFields" :key="k"
            >{{ title
            }}<input
              class="anx-input"
              :value="form.rules[k].join(', ')"
              @change="assign(k, $event)"
              placeholder="逗号分隔，留空不限制"
          /></label>
          <label><input type="checkbox" v-model="form.rules.ignoreDrafts" /> 跳过草稿 PR</label>
          <label
            ><input type="checkbox" v-model="form.rules.autoIssue" /> 预授权命中新建或重开 Issue
            后使用本机模型排查</label
          >
          <small>还需授权自动模式、问题分析权限和部署开关。会占用预算，不自动发布。</small>
          <small>保存后在「事件模拟」验证。GitHub 事件仅产生只读判断记录。</small>
        </div>
        <div v-if="tab === 'identity'" class="stack">
          <label
            >机器人名称<input
              class="anx-input"
              v-model="form.name"
              maxlength="48"
              placeholder="例如 订单维护助手"
          /></label>
          <div class="row">
            头像<button
              type="button"
              v-for="(label, k) in avatars"
              :key="k"
              class="icon portrait"
              :aria-label="label"
              :aria-pressed="form.avatar === k"
              @click="form.avatar = k"
            >
              <img v-if="k === 'owl'" src="/favicon.svg" alt="" /><Icon v-else :name="k" />
            </button>
          </div>
          <b>角色</b>
          <div class="choices">
            <button
              type="button"
              v-for="(label, k) in roles"
              :key="k"
              :aria-pressed="form.role === k"
              @click="chooseRole(k)"
            >
              {{ label }}
            </button>
          </div>
          <label
            >职责说明<textarea class="anx-textarea" v-model="form.duties" rows="3" maxlength="240" />
          </label>
          <small>角色预填职责和任务权限。名称和头像仅用于 Merowl 后台。</small>
        </div>
        <div class="stack" v-if="tab === 'scope'">
          <b>绑定仓库</b><small>一个仓库只允许一个主机器人。停用会保留绑定，取消勾选并保存可解绑。</small>
          <label v-for="r in activeRepos" :key="r.id"
            ><input type="checkbox" v-model="form.repoIds" :value="r.id" :disabled="!!owner(r.id)" />
            {{ r.github?.fullName ?? r.mountKey }}
            <small v-if="owner(r.id)">已绑定 {{ owner(r.id)?.name }}</small></label
          >
          <p v-if="!activeRepos.length">请先在项目仓库接入仓库。</p>
          <b>固定模型与凭证</b>
          <div class="choices">
            <button
              type="button"
              v-for="m in services?.items"
              :key="m.id"
              :disabled="!m.enabled || m.credentialEnabled === false"
              :aria-pressed="form.modelId === m.id"
              @click="form.modelId = m.id"
            >
              {{ m.model }} · {{ m.credentialName ?? '免密' }} · {{ m.endpoint }}
            </button>
          </div>
          <p v-if="!services?.items.length">请在「模型与用量」添加模型。</p>
          <label
            >机器人累计预算（元）<input
              class="anx-input"
              type="number"
              min="0"
              step="0.0001"
              max="1000000"
              v-model.number="form.budget"
          /></label>
          <small>0 元仅限免费任务。机器人跨仓库累计，其他预算与任务绑定同时生效，冲突时停止。</small>
        </div>

        <div v-if="tab === 'instructions'" class="stack">
          <b>表达风格</b>
          <div class="row">
            <button
              class="secondary"
              type="button"
              v-for="tone in tones"
              :key="tone"
              :aria-pressed="form.tone === tone"
              @click="form.tone = tone"
            >
              {{ tone }}
            </button>
          </div>
          <label
            >自定义提示词<textarea v-model="form.prompt" class="anx-textarea" rows="6" maxlength="600" />
          </label>
          <small
            >{{ form.prompt.length }} / 600 ·
            职责和提示词随任务发送给模型。请勿填写密钥或隐私资料，系统安全规则始终优先。</small
          >
          <button type="button" v-if="current" class="link" :disabled="busy" @click="revisions">
            查看提示词历史
          </button>
          <article v-for="r in history" :key="r.version">
            <b>v{{ r.version }} · {{ r.tone }} · {{ roles[r.role] }}</b>
            <p>{{ r.duties }}</p>
            <p>{{ r.prompt }}</p>
            <button type="button" class="link" @click="restore(r)">带入此版本</button>
          </article>
        </div>
        <div v-if="tab === 'safety'" class="stack">
          <div class="choices">
            <button
              type="button"
              v-for="(label, k) in modes"
              :key="k"
              :disabled="!current && k !== 'observe'"
              :aria-pressed="form.mode === k"
              @click="form.mode = k"
            >
              {{ label }}
            </button>
          </div>
          <small
            >首次创建固定观察模式。观察与人工审批按轮确认，授权自动可在本地模型首轮确认后继续复核。</small
          >
          <b>数据与任务权限</b>
          <label v-for="(label, k) in tasks" :key="k"
            ><input type="checkbox" v-model="form.permissions[k]" /> {{ label }}</label
          >
          <small>问答与分析包含读取已授权代码片段。远程调用还需要部署者许可与逐轮材料确认。</small>
          <div class="notice">
            <b>平台动作预览 · 写入关闭</b>
            <p v-for="k in actions" :key="k">
              {{ tasks[k] }} ·
              {{
                !form.permissions[k]
                  ? '未授权'
                  : form.mode === 'observe'
                    ? '仅观察'
                    : form.mode === 'assist'
                      ? '需人工审批'
                      : '申请自动执行'
              }}
              · 未连接 GitHub App
            </p>
            <small>不会发布评论、打标签、执行源码、批准或合并 PR。</small>
          </div>
        </div>
        <div class="notice">
          <small
            >{{ form.repoIds.length }} 个仓库 · {{ model?.model ?? '未选择模型' }} ·
            {{ model?.credentialName ?? '免密' }} · ¥{{ form.budget }}</small
          >
          <p v-for="w in warnings" :key="w">{{ w }}</p>
        </div>
        <p v-if="error" role="alert">{{ error }}</p>
        <div class="row">
          <button type="button" class="link" :disabled="busy" @click="select(current)">重置表单</button>
          <button
            class="anx-btn primary end"
            :disabled="
              busy ||
              !form.name.trim() ||
              !form.duties.trim() ||
              !form.modelId ||
              typeof form.budget !== 'number' ||
              form.budget < 0
            "
          >
            {{ current ? '保存配置' : '创建机器人' }}
          </button>
        </div>
      </form>
    </div>
  </div>
</template>
<style scoped>
.tooltabs button[aria-pressed='true'] {
  background: var(--surface-2);
  color: var(--purple-text);
}
.botspace {
  display: grid;
  grid-template-columns: minmax(240px, 1fr) minmax(0, 2.6fr);
  align-items: start;
  gap: 18px;
  overflow-wrap: anywhere;
}
.row {
  flex-wrap: wrap;
}
.portrait {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 34px;
  height: 34px;
  border-radius: 10px;
  color: var(--purple-text);
  background: var(--surface-2);
  border: 1px solid var(--border);
}
.portrait img {
  width: 26px;
  height: 26px;
}
.botrow {
  display: flex;
  gap: 10px;
  align-items: center;
}
small {
  display: block;
}
.notice,
article {
  border-top: 1px solid var(--border);
  padding-top: 12px;
}
p {
  margin: 6px 0;
  white-space: pre-wrap;
}
button {
  max-width: 100%;
  overflow-wrap: anywhere;
  white-space: normal;
}
button[aria-pressed='true'] {
  color: var(--purple-text);
  border-color: currentColor;
}
[role='alert'] {
  color: var(--danger);
}
@media (max-width: 860px) {
  .botspace {
    grid-template-columns: minmax(0, 1fr);
  }
  .tabs {
    display: grid;
    grid-template-columns: 1fr 1fr;
  }
}
</style>
