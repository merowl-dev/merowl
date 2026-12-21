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
import TabBar from './design/vue/ui/TabBar.vue'
import PanelBlock from './design/vue/ui/PanelBlock.vue'
import SegmentedControl from './design/vue/ui/SegmentedControl.vue'
import Badge from './design/vue/ui/Badge.vue'
import AlertBox from './design/vue/ui/AlertBox.vue'
const props = defineProps<{ space: string }>()
const emit = defineEmits<{ error: [e: unknown] }>()
const [, callbackId, callback = ''] = location.hash.split('/')
type Tool = 'config' | 'templates' | 'simulate' | 'activity' | 'github'
type ConfigTab = 'identity' | 'scope' | 'instructions' | 'safety' | 'events'
const tool = ref<Tool>(location.hash.startsWith('#bots/') ? 'github' : 'config')
const tools: Record<Tool, string> = {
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
  tab = ref<ConfigTab>('identity')
const roles: Record<string, string> = {
  maintainer: '全能维护',
  issue: 'Issue 定位',
  review: '代码审查',
  knowledge: '知识助手',
  custom: '自定义',
}
const duties: Record<string, string> = {
  maintainer: '结合项目知识回答代码问题，排查缺陷并给出可验证的修复建议。',
  issue: '定位问题根因，列出证据、影响范围和缺失信息。',
  review: '检查变更风险、边界条件与回归测试覆盖。',
  knowledge: '解释模块职责、业务规则和代码实现的差异。',
  custom: '',
}
const modes: Record<string, string> = { observe: '观察模式', assist: '人工审批', auto: '授权自动' }
const actions = ['comment', 'label'] as const
const tones: BotConfig['tone'][] = ['专业', '简洁', '友好', '教学']
const toneOptions = tones.map((tone) => ({ value: tone, label: tone }))
const avatars = { owl: '猫头鹰', code: '代码', shield: '守护', book: '知识', zap: '闪电' }
const tasks: Record<keyof BotConfig['permissions'], string> = {
  ask: '代码问答',
  analysis: '问题分析',
  knowledge: '引用已确认知识',
  remote: '允许远程模型',
  comment: '评论意向',
  label: '标签意向',
}
const tabs: Record<ConfigTab, string> = {
  events: '触发规则',
  identity: '身份与职责',
  scope: '仓库与模型',
  instructions: '提示词',
  safety: '模式与权限',
}
function setTool(value: string) {
  if (value in tools) tool.value = value as Tool
}
function setTab(value: string) {
  if (value in tabs) tab.value = value as ConfigTab
}
function setTone(value: string) {
  if ((tones as string[]).includes(value)) form.value.tone = value as BotConfig['tone']
}
function setMode(value: string) {
  if (!current.value && value !== 'observe') return
  if (value === 'observe' || value === 'assist' || value === 'auto') form.value.mode = value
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
    duties: duties.maintainer ?? '',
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
function chooseRole(role: string) {
  if (!(role in roles)) return
  const next = role as BotConfig['role']
  const f = form.value
  if (f.duties === (duties[f.role] ?? '') || !f.duties) f.duties = duties[next] ?? ''
  f.role = next
  f.permissions.ask = next !== 'issue' && next !== 'review'
  f.permissions.analysis = next !== 'knowledge'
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
  const { name, role, avatar, duties: duty, prompt, tone, mode, enabled, modelId, budget, repoIds, permissions } = b
  form.value = {
    rules: b.rules ? { ...b.rules, events: [...b.rules.events] } : initial().rules,
    name,
    role,
    avatar,
    duties: duty,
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
  <div class="anx-stack-4">
    <TabBar :active="tool" class="tooltabs">
      <button
        v-for="(label, key) in tools"
        :key="key"
        type="button"
        role="tab"
        class="anx-tab"
        :aria-selected="tool === key"
        @click="setTool(key)"
      >
        {{ label }}
      </button>
    </TabBar>

    <div class="botspace">
      <PanelBlock title="机器人" :subtitle="items.length + ' 个'">
        <template #actions>
          <button
            type="button"
            class="anx-iconbtn"
            aria-label="刷新机器人"
            title="刷新机器人"
            :disabled="busy"
            @click="run(() => load())"
          >
            <Icon name="refresh" />
          </button>
        </template>
        <div class="anx-stack-3">
          <button type="button" class="anx-btn anx-btn--primary anx-btn--block" :disabled="busy" @click="applyBlank">
            <Icon name="plus" /> 新建机器人
          </button>
          <p v-if="!items.length" class="anx-t-muted anx-t-xs">
            创建后，在绑定仓库的代码问答或问题分析中选择机器人。
          </p>
          <button
            v-for="b in items"
            :key="b.id"
            type="button"
            class="botrow"
            :aria-pressed="editId === b.id"
            :disabled="busy"
            @click="select(b)"
          >
            <span class="anx-appicon anx-appicon--sm" aria-hidden="true">
              <img v-if="b.avatar === 'owl'" src="/favicon.svg" alt="" />
              <Icon v-else :name="b.avatar" :size="18" />
            </span>
            <span class="bot-meta">
              <b>{{ b.name }}</b>
              <small>{{ b.enabled ? modes[b.mode] : '已停用' }} · {{ b.repoIds.length }} 个仓库</small>
            </span>
          </button>
        </div>
      </PanelBlock>

      <div class="anx-panel" v-if="!services" role="status">
        <div class="anx-panel__body anx-t-muted">{{ error || '正在读取机器人、仓库与模型…' }}</div>
      </div>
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
      <form v-else class="anx-panel" @submit.prevent="save">
        <div class="anx-panel__head form-head">
          <div class="anx-row-3 anx-wrap">
            <span class="anx-appicon anx-appicon--sm" aria-hidden="true">
              <img v-if="form.avatar === 'owl'" src="/favicon.svg" alt="" />
              <Icon v-else :name="form.avatar" :size="18" />
            </span>
            <h2>{{ form.name || '新建机器人' }}</h2>
            <Badge :text="modes[form.mode] ?? form.mode" tone="neutral" />
            <span v-if="current" class="anx-t-xs anx-t-muted">v{{ current.version }}</span>
          </div>
          <div class="anx-panel__head-actions">
            <label class="anx-checkline enable-check">
              <input type="checkbox" v-model="form.enabled" />
              <span class="anx-checkline__text">启用</span>
            </label>
          </div>
        </div>
        <div class="anx-panel__body anx-stack-4">
          <p v-if="current" class="anx-t-xs anx-t-muted">
            已调用 {{ current.calls }} 次 · 已用 ¥{{ Number(current.used) }} · 预留 ¥{{
              Number(current.held)
            }}
            · 累计上限 ¥{{ current.budget }}
          </p>

          <TabBar :active="tab" class="config-tabs">
            <button
              type="button"
              role="tab"
              class="anx-tab"
              v-for="(label, k) in tabs"
              :key="k"
              :aria-selected="tab === k"
              @click="setTab(k)"
            >
              {{ label }}
            </button>
          </TabBar>

          <div v-if="tab === 'events'" class="anx-stack-3">
            <h3 class="anx-t-h3">事件订阅</h3>
            <p class="anx-t-muted anx-t-sm">
              默认不订阅。排除标签优先；允许标签或标题关键词各自匹配任一项。机器人事件始终过滤。
            </p>
            <div class="anx-row-3 anx-wrap">
              <label v-for="(title, k) in triggers" :key="k" class="anx-checkline">
                <input type="checkbox" v-model="form.rules.events" :value="k" />
                <span class="anx-checkline__text">{{ title }}</span>
              </label>
            </div>
            <div class="anx-field" v-for="(title, k) in ruleFields" :key="k">
              <label class="anx-field__label" :for="'rule-' + k">{{ title }}</label>
              <input
                :id="'rule-' + k"
                class="anx-input"
                :value="form.rules[k].join(', ')"
                @change="assign(k, $event)"
                placeholder="逗号分隔，留空不限制"
              />
            </div>
            <label class="anx-checkline">
              <input type="checkbox" v-model="form.rules.ignoreDrafts" />
              <span class="anx-checkline__text">跳过草稿 PR</span>
            </label>
            <label class="anx-checkline">
              <input type="checkbox" v-model="form.rules.autoIssue" />
              <span class="anx-checkline__text">预授权命中新建或重开 Issue 后使用本机模型排查</span>
            </label>
            <p class="anx-t-muted anx-t-xs">
              还需授权自动模式、问题分析权限和部署开关。会占用预算，不自动发布。
            </p>
            <p class="anx-t-muted anx-t-xs">保存后在「事件模拟」验证。GitHub 事件仅产生只读判断记录。</p>
          </div>

          <div v-if="tab === 'identity'" class="anx-stack-4">
            <div class="anx-field">
              <label class="anx-field__label" for="bot-name">机器人名称</label>
              <input
                id="bot-name"
                class="anx-input"
                v-model="form.name"
                maxlength="48"
                placeholder="例如 订单维护助手"
              />
            </div>
            <div class="anx-stack-2">
              <span class="anx-field__label">头像</span>
              <div class="anx-row-2 anx-wrap">
                <button
                  type="button"
                  v-for="(label, k) in avatars"
                  :key="k"
                  class="avatar-option"
                  :aria-label="label"
                  :aria-pressed="form.avatar === k"
                  @click="form.avatar = k"
                >
                  <img v-if="k === 'owl'" src="/favicon.svg" alt="" /><Icon v-else :name="k" :size="20" />
                </button>
              </div>
            </div>
            <div class="anx-stack-2">
              <span class="anx-field__label">角色</span>
              <div class="anx-row-2 anx-wrap">
                <button
                  type="button"
                  v-for="(label, k) in roles"
                  :key="k"
                  class="anx-btn anx-btn--sm"
                  :class="form.role === k ? 'anx-btn--primary' : 'anx-btn--ghost'"
                  :aria-pressed="form.role === k"
                  @click="chooseRole(k)"
                >
                  {{ label }}
                </button>
              </div>
            </div>
            <div class="anx-field">
              <label class="anx-field__label" for="bot-duties">职责说明</label>
              <textarea
                id="bot-duties"
                class="anx-textarea"
                v-model="form.duties"
                rows="3"
                maxlength="240"
              ></textarea>
            </div>
            <p class="anx-t-muted anx-t-xs">角色预填职责和任务权限。名称和头像仅用于 Merowl 后台。</p>
          </div>

          <div class="anx-stack-4" v-if="tab === 'scope'">
            <div class="anx-stack-2">
              <span class="anx-field__label">绑定仓库</span>
              <p class="anx-t-muted anx-t-xs">
                一个仓库只允许一个主机器人。停用会保留绑定，取消勾选并保存可解绑。
              </p>
              <label v-for="r in activeRepos" :key="r.id" class="anx-checkline">
                <input type="checkbox" v-model="form.repoIds" :value="r.id" :disabled="!!owner(r.id)" />
                <span class="anx-checkline__text">
                  <strong>{{ r.github?.fullName ?? r.mountKey }}</strong>
                  <span v-if="owner(r.id)" class="checkline-note">已绑定 {{ owner(r.id)?.name }}</span>
                </span>
              </label>
              <p v-if="!activeRepos.length" class="anx-t-muted">请先在项目仓库接入仓库。</p>
            </div>
            <div class="anx-stack-2">
              <span class="anx-field__label">固定模型与凭证</span>
              <div class="anx-row-2 anx-wrap">
                <button
                  type="button"
                  v-for="m in services?.items"
                  :key="m.id"
                  class="anx-btn anx-btn--sm choice-btn"
                  :class="form.modelId === m.id ? 'anx-btn--primary' : 'anx-btn--ghost'"
                  :disabled="!m.enabled || m.credentialEnabled === false"
                  :aria-pressed="form.modelId === m.id"
                  @click="form.modelId = m.id"
                >
                  {{ m.model }} · {{ m.credentialName ?? '免密' }} · {{ m.endpoint }}
                </button>
              </div>
              <p v-if="!services?.items.length" class="anx-t-muted">请在「模型与用量」添加模型。</p>
            </div>
            <div class="anx-field">
              <label class="anx-field__label" for="bot-budget">机器人累计预算（元）</label>
              <input
                id="bot-budget"
                class="anx-input"
                type="number"
                min="0"
                step="0.0001"
                max="1000000"
                v-model.number="form.budget"
              />
            </div>
            <p class="anx-t-muted anx-t-xs">
              0 元仅限免费任务。机器人跨仓库累计，其他预算与任务绑定同时生效，冲突时停止。
            </p>
          </div>

          <div v-if="tab === 'instructions'" class="anx-stack-4">
            <div class="anx-stack-2">
              <span class="anx-field__label">表达风格</span>
              <SegmentedControl :model-value="form.tone" :options="toneOptions" @update:model-value="setTone" />
            </div>
            <div class="anx-field">
              <label class="anx-field__label" for="bot-prompt">自定义提示词</label>
              <textarea
                id="bot-prompt"
                v-model="form.prompt"
                class="anx-textarea"
                rows="6"
                maxlength="600"
              ></textarea>
            </div>
            <p class="anx-t-muted anx-t-xs">
              {{ form.prompt.length }} / 600 ·
              职责和提示词随任务发送给模型。请勿填写密钥或隐私资料，系统安全规则始终优先。
            </p>
            <div v-if="current">
              <button
                type="button"
                class="anx-btn anx-btn--quiet anx-btn--sm"
                :disabled="busy"
                @click="revisions"
              >
                查看提示词历史
              </button>
            </div>
            <div class="anx-stack-3" v-if="history.length">
              <article v-for="r in history" :key="r.version" class="anx-stack-2 item">
                <b>v{{ r.version }} · {{ r.tone }} · {{ roles[r.role] }}</b>
                <p class="anx-t-sm prompt-text">{{ r.duties }}</p>
                <p class="anx-t-sm prompt-text">{{ r.prompt }}</p>
                <div>
                  <button
                    type="button"
                    class="anx-btn anx-btn--quiet anx-btn--sm"
                    @click="restore(r)"
                  >
                    带入此版本
                  </button>
                </div>
              </article>
            </div>
          </div>

          <div v-if="tab === 'safety'" class="anx-stack-4">
            <div class="anx-stack-2">
              <span class="anx-field__label">运行模式</span>
              <div class="anx-row-2 anx-wrap">
                <button
                  type="button"
                  v-for="(label, k) in modes"
                  :key="k"
                  class="anx-btn anx-btn--sm"
                  :class="form.mode === k ? 'anx-btn--primary' : 'anx-btn--ghost'"
                  :disabled="!current && k !== 'observe'"
                  :aria-pressed="form.mode === k"
                  @click="setMode(k)"
                >
                  {{ label }}
                </button>
              </div>
              <p class="anx-t-muted anx-t-xs">
                首次创建固定观察模式。观察与人工审批按轮确认，授权自动可在本地模型首轮确认后继续复核。
              </p>
            </div>
            <div class="anx-stack-2">
              <span class="anx-field__label">数据与任务权限</span>
              <div class="anx-row-3 anx-wrap">
                <label v-for="(label, k) in tasks" :key="k" class="anx-checkline">
                  <input type="checkbox" v-model="form.permissions[k]" />
                  <span class="anx-checkline__text">{{ label }}</span>
                </label>
              </div>
              <p class="anx-t-muted anx-t-xs">
                问答与分析包含读取已授权代码片段。远程调用还需要部署者许可与逐轮材料确认。
              </p>
            </div>
            <div class="anx-alert anx-alert--info">
              <Icon name="info" :size="18" />
              <div class="anx-alert__body anx-stack-2">
                <p class="anx-alert__title">平台动作预览 · 写入关闭</p>
                <p class="anx-alert__text" v-for="k in actions" :key="k">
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
                <p class="anx-alert__text">不会发布评论、打标签、执行源码、批准或合并 PR。</p>
              </div>
            </div>
          </div>

          <div class="anx-stack-2">
            <p class="anx-t-xs anx-t-muted">
              {{ form.repoIds.length }} 个仓库 · {{ model?.model ?? '未选择模型' }} ·
              {{ model?.credentialName ?? '免密' }} · ¥{{ form.budget }}
            </p>
            <AlertBox v-if="warnings.length" tone="warn" title="保存前请核对" :lines="warnings" />
          </div>
          <AlertBox v-if="error" tone="danger" :text="error" />
          <div class="anx-row-2 anx-wrap">
            <button
              type="button"
              class="anx-btn anx-btn--quiet anx-btn--sm"
              :disabled="busy"
              @click="select(current)"
            >
              重置表单
            </button>
            <button
              type="submit"
              class="anx-btn anx-btn--primary anx-push"
              :disabled="
                busy ||
                !form.name.trim() ||
                !form.duties.trim() ||
                !form.modelId ||
                typeof form.budget !== 'number' ||
                form.budget < 0
              "
            >
              <span v-if="busy" class="anx-btn__spinner" aria-hidden="true"></span>
              {{ current ? '保存配置' : '创建机器人' }}
            </button>
          </div>
        </div>
      </form>
    </div>
  </div>
</template>
<style scoped>
.botspace {
  display: grid;
  grid-template-columns: minmax(240px, 1fr) minmax(0, 2.6fr);
  align-items: start;
  gap: 24px;
  overflow-wrap: anywhere;
}
.botrow {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 12px;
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
.botrow:hover:not(:disabled) {
  background: var(--paper);
  border-color: var(--hairline-hover);
}
.botrow[aria-pressed='true'] {
  background: var(--paper);
  border-color: var(--ink);
}
.botrow:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
.botrow .anx-appicon img {
  width: 20px;
  height: 20px;
}
.bot-meta {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.bot-meta b {
  font-size: 14px;
  font-weight: 600;
  overflow-wrap: anywhere;
}
.bot-meta small {
  color: var(--muted-text);
  font-size: 12px;
}
.form-head > div:first-child {
  align-items: center;
  gap: 10px;
}
.form-head .anx-appicon img {
  width: 20px;
  height: 20px;
}
.enable-check {
  align-items: center;
}
.enable-check input {
  margin: 0;
}
.avatar-option {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 44px;
  height: 44px;
  border: 1px solid var(--border);
  border-radius: var(--r);
  background: var(--surface);
  color: var(--ink);
  cursor: pointer;
  transition:
    background-color var(--t) var(--ease),
    border-color var(--t) var(--ease);
}
.avatar-option:hover {
  background: var(--paper);
  border-color: var(--hairline-hover);
}
.avatar-option[aria-pressed='true'] {
  background: var(--paper);
  border-color: var(--ink);
  box-shadow: inset 0 0 0 1px var(--ink);
}
.avatar-option img {
  width: 26px;
  height: 26px;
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
.checkline-note {
  display: block;
  color: var(--muted-text);
  font-size: 12px;
  margin-top: 2px;
}
.anx-checkline input:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
.prompt-text {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.item {
  padding-top: 12px;
  border-top: 1px solid var(--border);
}
@media (max-width: 860px) {
  .botspace {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
