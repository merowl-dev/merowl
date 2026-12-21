<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { Policy, Model, Endpoint, Task, Cap, Catalog } from '@merowl/contracts'
import { tasks } from './model-routing'
import { request, RequestError } from './session'
import { toast } from './design/vue/overlay/toast'
import AlertBox from './design/vue/ui/AlertBox.vue'
import Badge from './design/vue/ui/Badge.vue'
import FieldInput from './design/vue/ui/FieldInput.vue'
import SelectMenu from './design/vue/ui/SelectMenu.vue'
const props = defineProps<{
  view: string
  base: string
  policy: Policy
  models: Model[]
  endpoints: Endpoint[]
  catalog: Catalog
}>()
const emit = defineEmits<{ refresh: []; error: [e: unknown] }>()
const busy = ref(false),
  error = ref(''),
  endpoint = ref(props.endpoints[0]?.url ?? ''),
  name = ref(''),
  key = ref(''),
  rotate = ref(''),
  replacement = ref('')
const repos = computed(() => props.catalog.items.filter((r) => r.status === 'active'))
const repoOptions = computed(() =>
  repos.value.map((r) => ({ value: r.id, label: r.github?.fullName ?? r.mountKey })),
)
const repoId = ref(repos.value[0]?.id ?? ''),
  task = ref<Task>('default'),
  chosen = ref(''),
  scope = ref<Cap['scope']>('workspace'),
  target = ref('*'),
  amount = ref(0)
const route = computed(() =>
  props.policy.bindings.find((r) => r.repoId === repoId.value && r.task === task.value),
)
const modelName = (id: string) => {
  const m = props.models.find((x) => x.id === id)
  return m ? [m.model, m.credentialName ?? '无凭证', m.endpoint].join(' · ') : '模型已移除，需重新绑定'
}
const targets = computed<Record<string, string>>(() => {
  switch (scope.value) {
    case 'repo':
      return Object.fromEntries(repos.value.map((r) => [r.id, r.github?.fullName ?? r.mountKey]))
    case 'project':
      return Object.fromEntries(props.catalog.projects.map((r) => [r.id, r.name]))
    case 'credential':
      return Object.fromEntries(props.policy.credentials.map((k) => [k.id, k.name + ' · ' + k.endpoint]))
    case 'task':
      return Object.fromEntries(Object.entries(tasks).filter(([t]) => t !== 'default'))
    default:
      return { '*': '整个空间' }
  }
})
const cap = computed(() =>
  props.policy.limits.find((l) => l.scope === scope.value && l.target === target.value),
)
const scopeNames: Record<Cap['scope'], string> = {
  workspace: '工作空间',
  project: '项目',
  repo: '仓库',
  task: '任务',
  credential: '凭证',
}
watch([route, repoId, task], () => (chosen.value = route.value?.modelId ?? ''), { immediate: true })
watch(scope, () => (target.value = Object.keys(targets.value)[0] ?? ''))
watch([scope, target, cap], () => (amount.value = Number(cap.value?.amount ?? 0)), { immediate: true })
watch(rotate, () => (replacement.value = ''))

watch(endpoint, () => (key.value = ''))
const available = computed(() =>
  props.models.filter(
    (m) => m.enabled && m.credentialEnabled !== false && props.endpoints.some((e) => e.url === m.endpoint),
  ),
)
const credentialName = (id: string | null) =>
  props.policy.credentials.find((c) => c.id === id)?.name ?? '无凭证'
const repoName = (id: string | null) =>
  props.catalog.items.find((r) => r.id === id)?.github?.fullName ??
  props.catalog.items.find((r) => r.id === id)?.mountKey ??
  id ??
  '历史记录'
const taskName = (id: string) => Object.entries(tasks).find(([key]) => key === id)?.[1] ?? id
const label = (l: Cap) =>
  l.scope === 'workspace'
    ? '整个空间'
    : l.scope === 'task'
      ? taskName(l.target)
      : l.scope === 'repo'
        ? repoName(l.target)
        : l.scope === 'credential'
          ? credentialName(l.target)
          : (props.catalog.projects.find((p) => p.id === l.target)?.name ?? l.target)
const settling = ref(''),
  cost = ref('')
watch(settling, () => (cost.value = ''))
const reasons: Record<string, string> = {
  VERSION_MISMATCH: '配置或账单已变化，请刷新后重试。',
  KEY_UNAVAILABLE: '主密钥不可用，请检查 API 和 Worker 的主密钥配置。',
  CREDENTIAL_EXISTS: '同一服务下凭证名称已存在。',
  BUDGET_CHANGED: '额度不能低于已用和预留金额。',
  MODEL_DISABLED: '模型或凭证已停用。',
  VALIDATION_FAILED: '请核对名称、密钥或金额。',
}
async function send(path: string, data: object, method = 'POST') {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    await request(props.base + '/ai/' + path, method, data)
    key.value = ''
    replacement.value = ''
    rotate.value = ''
    name.value = ''
    settling.value = ''
    cost.value = ''
    emit('refresh')
    toast('已保存')
  } catch (e) {
    if (e instanceof RequestError && [401, 403].includes(e.status)) emit('error', e)
    else
      error.value =
        e instanceof RequestError ? (reasons[e.code] ?? '操作失败，请刷新核对。') : '连接失败，请刷新核对。'
  } finally {
    busy.value = false
  }
}
function updateLimit(value: number | null) {
  void send('limits', {
    scope: scope.value,
    target: target.value,
    version: cap.value?.version ?? 0,
    amount: value,
  })
}
type Dimension = 'day' | 'provider' | 'model' | 'repoId' | 'task'
const dimension = ref<Dimension>('day')
const dimensions: Record<Dimension, string> = {
  day: '日期',
  provider: '供应商端点',
  model: '模型',
  repoId: '仓库',
  task: '任务',
}
function setTask(value: string) {
  if (Object.prototype.hasOwnProperty.call(tasks, value)) task.value = value as Task
}
function setScope(value: string) {
  if (value in scopeNames) scope.value = value as Cap['scope']
}
function setDimension(value: string) {
  if (value in dimensions) dimension.value = value as Dimension
}
const stats = computed(() => {
  const groups = new Map<
    string,
    { name: string; calls: number; tokens: number; cost: bigint; pending: number }
  >()
  for (const row of props.policy.usage) {
    const name =
      dimension.value === 'repoId'
        ? repoName(row.repoId)
        : dimension.value === 'task'
          ? taskName(row.task)
          : (row[dimension.value] ?? '历史')
    const g = groups.get(name) ?? { name, calls: 0, tokens: 0, cost: 0n, pending: 0 }
    g.calls += row.calls
    g.tokens += Number(row.tokens)
    g.cost +=
      BigInt(row.cost.split('.')[0] ?? '0') * 100000000n +
      BigInt((row.cost.split('.')[1] ?? '').padEnd(8, '0'))
    g.pending += row.pending
    groups.set(name, g)
  }
  return [...groups.values()]
})
const states: Record<string, string> = {
  settled: '已结算',
  sending: '调用中',
  reserved: '已预留',
  released: '已释放',
  unknown: '待核账',
}
const callTones: Record<string, string> = {
  settled: 'ok',
  sending: 'warn',
  reserved: 'warn',
  released: 'neutral',
  unknown: 'danger',
}
</script>
<template>
  <div class="anx-stack-4 policy">
    <AlertBox v-if="error" tone="danger" :text="error" />

    <div class="anx-grid-2" v-if="view === 'credentials'">
      <section class="anx-panel">
        <div class="anx-panel__head">
          <div>
            <h2>凭证库 · {{ policy.credentials.length }}</h2>
          </div>
        </div>
        <div class="anx-panel__body anx-stack-4">
          <p class="anx-t-muted anx-t-sm">
            密钥仅写入。轮换和停用将使旧报价、未发送的任务失效，已发请求仍需核账。
          </p>
          <p v-if="!policy.credentials.length" class="anx-t-muted">
            暂无凭证。本地免密模型可以直接添加。
          </p>
          <article class="anx-stack-3 item" v-for="c in policy.credentials" :key="c.id">
            <div class="anx-row-2 anx-wrap">
              <b>{{ c.name }} · v{{ c.version }}</b>
              <Badge :text="c.enabled ? '可用' : '已停用'" :tone="c.enabled ? 'ok' : 'neutral'" />
            </div>
            <span class="anx-tag endpoint-tag">{{ c.endpoint }}</span>
            <p class="anx-t-xs anx-t-muted">
              关联 {{ models.filter((m) => m.credentialId === c.id).length }} 个模型
            </p>
            <div class="anx-row-2 anx-wrap">
              <button
                type="button"
                class="anx-btn anx-btn--ghost anx-btn--sm"
                :disabled="busy"
                @click="send('credentials/' + c.id, { version: c.version, enabled: !c.enabled }, 'PATCH')"
              >
                {{ c.enabled ? '停用凭证' : '启用凭证' }}
              </button>
              <button
                type="button"
                class="anx-btn anx-btn--quiet anx-btn--sm"
                @click="rotate = rotate === c.id ? '' : c.id"
              >
                轮换密钥
              </button>
            </div>
            <form
              v-if="rotate === c.id"
              class="anx-stack-3"
              @submit.prevent="send('credentials/' + c.id, { version: c.version, key: replacement }, 'PATCH')"
            >
              <FieldInput
                v-model="replacement"
                :id="'rotate-key-' + c.id"
                label="替换密钥"
                type="password"
                autocomplete="new-password"
                required
                aria-label="替换密钥"
              />
              <div class="anx-form-actions">
                <button type="submit" class="anx-btn anx-btn--ghost anx-btn--sm" :disabled="busy">
                  确认轮换
                </button>
              </div>
            </form>
          </article>
        </div>
      </section>

      <form
        class="anx-panel"
        autocomplete="off"
        @submit.prevent="send('credentials', { endpoint, name, key })"
      >
        <div class="anx-panel__head">
          <div>
            <h2>新增凭证</h2>
          </div>
        </div>
        <div class="anx-panel__body anx-stack-4">
          <div class="anx-row-2 anx-wrap">
            <button
              type="button"
              v-for="e in endpoints"
              :key="e.url"
              class="anx-btn anx-btn--sm choice-btn"
              :class="endpoint === e.url ? 'anx-btn--primary' : 'anx-btn--ghost'"
              :aria-pressed="endpoint === e.url"
              @click="endpoint = e.url"
            >
              {{ e.local ? '本地' : '外部' }} · {{ e.url }}
            </button>
          </div>
          <div class="anx-field">
            <label class="anx-field__label" for="credential-name">凭证名称</label>
            <input
              id="credential-name"
              class="anx-input"
              v-model.trim="name"
              required
              maxlength="64"
              placeholder="例如 团队开发"
            />
          </div>
          <FieldInput
            v-model="key"
            label="API Key"
            type="password"
            required
            autocomplete="new-password"
          />
          <p class="anx-t-muted anx-t-xs">仅允许同一端点的模型引用。保存后在「模型服务」选择该凭证。</p>
          <div class="anx-form-actions">
            <button type="submit" class="anx-btn anx-btn--primary" :disabled="busy || !endpoint">
              加密保存
            </button>
          </div>
        </div>
      </form>
    </div>

    <section v-if="view === 'routes'" class="anx-panel">
      <div class="anx-panel__head">
        <div>
          <h2>仓库与任务绑定</h2>
        </div>
      </div>
      <div class="anx-panel__body anx-stack-4">
        <p class="anx-t-muted anx-t-sm">
          任务专属设置优先于仓库默认。未绑定时手动选模型。绑定失效会阻止任务。Issue 已启用专属路由，PR 为预留配置。
        </p>
        <div class="anx-stack-2" v-if="repos.length">
          <span class="anx-field__label">仓库</span>
          <div class="policy-select">
            <SelectMenu
              :model-value="repoId"
              :options="repoOptions"
              :disabled="busy"
              aria-label="选择仓库"
              placeholder="选择仓库"
              @update:model-value="repoId = $event"
            />
          </div>
        </div>
        <p v-else class="anx-t-muted">请先接入仓库。</p>
        <div class="anx-stack-2">
          <span class="anx-field__label">任务</span>
          <div class="anx-row-2 anx-wrap">
            <button
              type="button"
              class="anx-btn anx-btn--sm"
              v-for="(name, k) in tasks"
              :key="k"
              :class="task === k ? 'anx-btn--primary' : 'anx-btn--ghost'"
              :aria-pressed="task === k"
              @click="setTask(k)"
            >
              {{ name }}
            </button>
          </div>
        </div>
        <div class="anx-stack-2">
          <span class="anx-field__label">模型</span>
          <div class="anx-row-2 anx-wrap">
            <button
              type="button"
              class="anx-btn anx-btn--sm choice-btn"
              :class="!chosen ? 'anx-btn--primary' : 'anx-btn--ghost'"
              :aria-pressed="!chosen"
              @click="chosen = ''"
            >
              {{ task === 'default' ? '手动选择' : '继承仓库默认' }}
            </button>
            <button
              v-for="m in available"
              :key="m.id"
              type="button"
              class="anx-btn anx-btn--sm choice-btn"
              :class="chosen === m.id ? 'anx-btn--primary' : 'anx-btn--ghost'"
              :aria-pressed="chosen === m.id"
              @click="chosen = m.id"
            >
              {{ modelName(m.id) }}
            </button>
          </div>
        </div>
        <div class="anx-form-actions">
          <button
            type="button"
            class="anx-btn anx-btn--primary"
            :disabled="busy || !repoId"
            @click="send('routes', { repoId, task, modelId: chosen || null, version: route?.version ?? 0 })"
          >
            保存绑定
          </button>
        </div>
        <div class="anx-stack-3" v-if="policy.bindings.filter((x) => x.repoId === repoId && x.modelId).length">
          <article
            v-for="r in policy.bindings.filter((x) => x.repoId === repoId && x.modelId)"
            :key="r.task"
            class="anx-stack-2 item"
          >
            <b>{{ tasks[r.task] }}</b>
            <p class="anx-t-sm">
              {{ r.modelId && modelName(r.modelId) }}
              {{ available.some((m) => m.id === r.modelId) ? '' : '· 不可用' }}
            </p>
          </article>
        </div>
      </div>
    </section>

    <section v-if="view === 'limits'" class="anx-panel">
      <div class="anx-panel__head">
        <div>
          <h2>累计硬预算</h2>
        </div>
      </div>
      <div class="anx-panel__body anx-stack-4">
        <p class="anx-t-muted anx-t-sm">
          模型和所有适用层同时生效。已用、在途预留及待核账金额共同占用额度。0
          元只允许免费调用，未设限的层仍受其他层约束。
        </p>
        <div class="anx-stack-2">
          <span class="anx-field__label">范围</span>
          <div class="anx-row-2 anx-wrap">
            <button
              type="button"
              class="anx-btn anx-btn--sm"
              v-for="(v, k) in scopeNames"
              :key="k"
              :class="scope === k ? 'anx-btn--primary' : 'anx-btn--ghost'"
              :aria-pressed="scope === k"
              @click="setScope(k)"
            >
              {{ v }}
            </button>
          </div>
        </div>
        <div class="anx-stack-2">
          <span class="anx-field__label">目标</span>
          <div class="anx-row-2 anx-wrap">
            <button
              type="button"
              class="anx-btn anx-btn--sm choice-btn"
              v-for="(v, k) in targets"
              :key="k"
              :class="target === k ? 'anx-btn--primary' : 'anx-btn--ghost'"
              :aria-pressed="target === k"
              @click="target = String(k)"
            >
              {{ v }}
            </button>
          </div>
        </div>
        <form class="anx-stack-3" @submit.prevent="updateLimit(amount)">
          <div class="anx-field">
            <label class="anx-field__label" for="limit-amount">限额（元）</label>
            <input
              id="limit-amount"
              class="anx-input"
              type="number"
              min="0"
              max="100000000"
              step="0.0001"
              v-model.number="amount"
              required
            />
          </div>
          <div class="anx-form-actions anx-wrap">
            <button type="submit" class="anx-btn anx-btn--primary" :disabled="busy || !target">
              保存限额
            </button>
            <button
              v-if="cap && cap.amount !== null"
              type="button"
              class="anx-btn anx-btn--quiet anx-btn--sm"
              :disabled="busy"
              @click="updateLimit(null)"
            >
              解除本层限额
            </button>
          </div>
        </form>
        <div class="anx-stack-3">
          <article
            class="anx-stack-2 item"
            v-for="l in policy.limits.filter((x) => x.amount !== null)"
            :key="l.scope + l.target"
          >
            <b>{{ scopeNames[l.scope] }} · {{ label(l) }}</b>
            <progress class="budget-progress" :max="Number(l.amount) || 1" :value="Number(l.used) + Number(l.held)" />
            <p class="anx-t-xs anx-t-muted">
              已用 ¥{{ Number(l.used) }} · 预留 ¥{{ Number(l.held) }} · 上限 ¥{{ Number(l.amount) }}
            </p>
          </article>
        </div>
      </div>
    </section>

    <section v-if="view === 'usage'" class="anx-panel">
      <div class="anx-panel__head">
        <div>
          <h2>最近 30 天 · UTC</h2>
        </div>
      </div>
      <div class="anx-panel__body anx-stack-4">
        <p class="anx-t-muted anx-t-sm">
          按预留日期统计。用量未知部分不计入 Token
          合计。费用根据配置单价和人工核账汇总，实际扣款请对照供应商账单。
        </p>
        <div class="anx-row-2 anx-wrap">
          <button
            type="button"
            v-for="(name, k) in dimensions"
            :key="k"
            class="anx-btn anx-btn--sm"
            :class="dimension === k ? 'anx-btn--primary' : 'anx-btn--ghost'"
            :aria-pressed="dimension === k"
            @click="setDimension(k)"
          >
            {{ name }}
          </button>
        </div>
        <p v-if="!stats.length" class="anx-t-muted">暂无调用数据。</p>
        <div class="anx-stack-3">
          <article v-for="g in stats" :key="g.name" class="anx-stack-2 item">
            <div class="anx-row-2 anx-wrap">
              <b>{{ g.name }}</b>
              <strong class="anx-push">¥{{ Number(g.cost) / 1e8 }}</strong>
            </div>
            <p class="anx-t-xs anx-t-muted">
              {{ g.calls }} 次调用 · {{ g.tokens }} Token · {{ g.pending }} 次待核账
            </p>
          </article>
        </div>
      </div>
    </section>

    <section v-if="view === 'calls'" class="anx-panel">
      <div class="anx-panel__head">
        <div>
          <h2>调用记录</h2>
        </div>
      </div>
      <div class="anx-panel__body anx-stack-4">
        <p class="anx-t-muted anx-t-sm">最多 100 条，优先显示待核账项。仅展示调用元数据。</p>
        <p v-if="!policy.calls.length" class="anx-t-muted">暂无记录。</p>
        <div class="anx-stack-3">
          <article class="anx-stack-3 item" v-for="r in policy.calls" :key="r.id">
            <div class="anx-row-2 anx-wrap">
              <b
                >{{ r.model }} · {{ taskName(r.task) }}
                {{ r.botId ? '· 机器人 ' + r.botId.slice(0, 8) + ' v' + r.botVersion : '' }}</b
              >
              <span
                class="anx-badge anx-push"
                :class="'anx-badge--' + (callTones[r.status] || 'neutral')"
                >{{ states[r.status] }}{{ r.reconciled ? ' · 人工核账' : '' }}</span
              >
            </div>
            <p class="anx-t-xs anx-t-muted">
              {{ new Date(r.createdAt).toLocaleString() }} · {{ repoName(r.repoId) }} ·
              {{ credentialName(r.credentialId) }} {{ r.credentialId ? 'v' + r.credentialVersion : '' }}
            </p>
            <span class="anx-tag endpoint-tag">{{ r.endpoint }} · {{ r.id }}</span>
            <p class="anx-t-sm">
              输入 {{ r.input ?? '未知' }} / 输出 {{ r.output ?? '未知' }} ·
              {{ r.duration === null ? '耗时未知' : r.duration + ' ms' }} · 预留 ¥{{ Number(r.held) }} ·
              {{ r.cost === null ? '未结算' : '费用 ¥' + Number(r.cost) }}
            </p>
            <p v-if="r.failure" class="anx-t-sm call-failure">{{ r.failure }}</p>
            <div v-if="r.status === 'unknown'">
              <button
                type="button"
                class="anx-btn anx-btn--quiet anx-btn--sm"
                @click="settling = r.id"
              >
                核对账单
              </button>
            </div>
            <form
              v-if="settling === r.id"
              class="anx-stack-3"
              @submit.prevent="send('attempts/' + r.id + '/reconcile', { cost, confirmed: true })"
            >
              <div class="anx-field">
                <label class="anx-field__label" :for="'reconcile-cost-' + r.id">
                  供应商确认金额（元）
                </label>
                <input
                  :id="'reconcile-cost-' + r.id"
                  class="anx-input"
                  v-model.trim="cost"
                  inputmode="decimal"
                  required
                />
                <p class="anx-field__hint">
                  仅在已核对供应商记录后提交。此操作释放对应预留并登记实际费用，不会重新发送请求。
                </p>
              </div>
              <div class="anx-form-actions">
                <button type="submit" class="anx-btn anx-btn--ghost" :disabled="busy">确认入账</button>
              </div>
            </form>
          </article>
        </div>
      </div>
    </section>
  </div>
</template>
<style scoped>
.policy {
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
.endpoint-tag {
  align-self: flex-start;
  max-width: 100%;
  white-space: normal;
  overflow-wrap: anywhere;
}
.item {
  padding-top: 14px;
  border-top: 1px solid var(--border);
}
.policy-select {
  max-width: 420px;
}
.budget-progress {
  width: 100%;
  height: 8px;
  accent-color: var(--acid);
}
.call-failure {
  color: var(--danger);
}
</style>
