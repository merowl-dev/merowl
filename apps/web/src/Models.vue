<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import ModelPolicy from './ModelPolicy.vue'
import type { Model, Endpoint, Policy, Catalog } from '@merowl/contracts'
import { request, RequestError } from './session'
import Icon from './design/vue/ui/Icon.vue'
import TabBar from './design/vue/ui/TabBar.vue'
import PanelBlock from './design/vue/ui/PanelBlock.vue'
import Badge from './design/vue/ui/Badge.vue'
import AlertBox from './design/vue/ui/AlertBox.vue'
import FieldInput from './design/vue/ui/FieldInput.vue'
import { confirmDialog } from './design/vue/overlay/manager'
import { toast } from './design/vue/overlay/toast'
const props = defineProps<{ space: string }>()
const emit = defineEmits<{ error: [error: unknown] }>()
const base = 'workspaces/' + props.space + '/models'
const policy = ref<Policy>(),
  catalog = ref<Catalog>(),
  credential = ref(''),
  view = ref('models')
const tabs = {
  models: '模型服务',
  credentials: '凭证管理',
  routes: '任务绑定',
  limits: '预算控制',
  calls: '调用记录',
  usage: '费用统计',
}
const endpoints = ref<Endpoint[]>([]),
  items = ref<Model[]>([])
const url = ref(''),
  model = ref(''),
  key = ref(''),
  input = ref(0),
  output = ref(0),
  budget = ref(0),
  choices = ref<string[]>([])
const busy = ref(false),
  error = ref(''),
  ready = ref(false)
const remote = computed(() => endpoints.value.find((e) => e.url === url.value)?.local === false)
const editing = ref(''),
  limit = ref(0)
function editBudget(m: Model) {
  editing.value = editing.value === m.id ? '' : m.id
  limit.value = Number(m.budget)
}
function adjust(m: Model) {
  void run(async () => {
    await request(base + '/' + m.id, 'PATCH', { budget: limit.value, previousBudget: Number(m.budget) })
    editing.value = ''
    await refresh()
    toast('已调整预算')
  })
}
const messages: Record<string, string> = {
  CREDENTIAL_CHANGED: '凭证已失效或服务不匹配，请刷新并重新选择。',

  BUDGET_CHANGED: '预算已变动，或者新预算低于已用和预留之和。请刷新。',
  MODEL_EXISTS: '该端点与凭证下的模型已经存在。',
  MODEL_UNAVAILABLE: '无法获取列表，请核对服务地址、网络与凭证，也可以手动填写模型。',
  KEY_UNAVAILABLE: '请先为 API 和 Worker 配置同一份本地主密钥。',
  VALIDATION_FAILED: '请检查模型标识、价格及预算（保留最多四位小数）。',
}
async function run(fn: () => Promise<void>) {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    await fn()
  } catch (e) {
    if (e instanceof RequestError && [401, 403].includes(e.status)) {
      items.value = []
      key.value = ''
      emit('error', e)
    } else
      error.value =
        e instanceof RequestError && messages[e.code]
          ? messages[e.code]!
          : '请求失败，请检查端点配置或稍后重试。'
  } finally {
    busy.value = false
  }
}
async function refresh() {
  const res = await request<{ items: Model[]; endpoints: Endpoint[] }>(base)
  policy.value = await request<Policy>('workspaces/' + props.space + '/ai/policy')
  catalog.value = await request<Catalog>('workspaces/' + props.space + '/repositories')
  endpoints.value = res.endpoints
  items.value = res.items
  if (!url.value) url.value = endpoints.value[0]?.url ?? ''
  ready.value = true
}
watch(credential, () => {
  key.value = ''
  choices.value = []
  model.value = ''
})
watch(view, () => {
  key.value = ''
  credential.value = ''
})

watch(url, () => {
  credential.value = ''
  key.value = ''
  choices.value = []
  model.value = ''
  error.value = ''
})
function config() {
  return {
    endpoint: url.value,
    key: credential.value ? undefined : key.value || undefined,
    credentialId: credential.value || undefined,
  }
}
function discover() {
  void run(async () => {
    choices.value = (await request<{ items: string[] }>(base + '/discover', 'POST', config())).items
    if (choices.value.length) model.value = choices.value[0]!
    toast({ title: '连接成功 · ' + choices.value.length + ' 个模型', duration: 1800 })
  })
}
function save() {
  void run(async () => {
    await request(base, 'POST', {
      ...config(),
      model: model.value,
      input: input.value,
      output: output.value,
      budget: budget.value,
    })
    key.value = ''
    model.value = ''
    await refresh()
    toast({ title: '模型已保存', duration: 1800 })
  })
}
function change(m: Model, remove = false) {
  const execute = () =>
    run(async () => {
      await request(
        base + '/' + m.id,
        remove ? 'DELETE' : 'PATCH',
        remove ? undefined : { enabled: !m.enabled },
      )
      await refresh()
    })
  if (!remove) return execute()
  confirmDialog({
    title: '移除模型？',
    desc: '移除模型并停止新请求，共享凭证仍保留在凭证库中，已发出的调用仍需结算。',
    tone: 'danger',
    confirmText: '确认移除',
    onConfirm: ({ close }) => {
      close()
      void execute()
    },
  })
}
onMounted(() => run(refresh))
</script>
<template>
  <div class="anx-stack-4">
    <div class="controls">
      <TabBar :active="view" class="models-tabs">
        <button
          v-for="(label, k) in tabs"
          :key="k"
          type="button"
          role="tab"
          class="anx-tab"
          :aria-selected="view === k"
          @click="view = k"
        >
          {{ label }}
        </button>
      </TabBar>
      <button
        type="button"
        class="anx-btn anx-btn--ghost anx-btn--sm"
        :disabled="busy"
        @click="run(refresh)"
      >
        <Icon name="refresh" />刷新数据
      </button>
    </div>
    <AlertBox v-if="error" tone="danger" :text="error" />
    <ModelPolicy
      v-if="view !== 'models' && policy && catalog"
      :key="view"
      :base="'workspaces/' + space"
      :policy="policy"
      :catalog="catalog"
      :models="items"
      :endpoints="endpoints"
      :view="view"
      @refresh="run(refresh)"
      @error="emit('error', $event)"
    />
    <div v-if="view === 'models'" class="anx-grid-2">
      <PanelBlock title="空间模型" :subtitle="items.length + ' 个'">
        <template #actions>
          <button
            type="button"
            class="anx-iconbtn"
            aria-label="刷新用量"
            title="刷新用量"
            :disabled="busy"
            @click="run(refresh)"
          >
            <Icon name="refresh" />
          </button>
        </template>
        <div class="anx-stack-4">
          <p v-if="!items.length && ready" class="anx-t-muted">
            还没有模型。选择部署者允许的服务，先获取列表或手动填写模型标识。
          </p>
          <article v-for="m in items" :key="m.id" class="anx-stack-3 model-item">
            <div class="anx-row-2 anx-wrap">
              <strong>{{ m.model }}</strong>
              <span class="anx-push"
                ><Badge :text="m.enabled ? '已启用' : '已停用'" :tone="m.enabled ? 'ok' : 'neutral'"
              /></span>
            </div>
            <span class="anx-tag endpoint-tag">{{ m.endpoint }}</span>
            <p class="anx-t-xs anx-t-muted">
              {{ m.credentialName ?? '免密' }} {{ m.credentialEnabled === false ? '· 凭证停用' : '' }} ·
              每百万输入 ¥{{ Number(m.input) }} / 输出 ¥{{ Number(m.output) }}
            </p>
            <p class="anx-t-xs anx-t-muted">
              已发起 {{ m.calls }} 次 · 已知用量 {{ m.tokens }} Token · 待核账 {{ m.unresolved }} 次
            </p>
            <progress
              class="budget-progress"
              :value="Math.min(Number(m.budget), Number(m.held) + Number(m.spent))"
              :max="Number(m.budget) || 1"
            />
            <p class="anx-t-xs anx-t-muted">
              已用 ¥{{ Number(m.spent) }} · 预留 ¥{{ Number(m.held) }} · 总额 ¥{{ Number(m.budget) }}
            </p>
            <div class="anx-row-2 anx-wrap">
              <button
                type="button"
                class="anx-btn anx-btn--ghost anx-btn--sm"
                :disabled="busy"
                @click="editBudget(m)"
              >
                {{ editing === m.id ? '取消' : '调整预算' }}
              </button>
              <button
                type="button"
                class="anx-btn anx-btn--ghost anx-btn--sm"
                :disabled="busy"
                @click="change(m)"
              >
                {{ m.enabled ? '停用' : '启用' }}
              </button>
              <span class="anx-push">
                <button
                  type="button"
                  class="anx-btn anx-btn--danger-quiet anx-btn--sm"
                  :disabled="busy"
                  @click="change(m, true)"
                >
                  移除
                </button>
              </span>
            </div>
            <form v-if="editing === m.id" class="anx-stack-3" @submit.prevent="adjust(m)">
              <div class="anx-field">
                <label class="anx-field__label" :for="'budget-' + m.id">新预算（元）</label>
                <input
                  :id="'budget-' + m.id"
                  class="anx-input"
                  required
                  type="number"
                  step="0.0001"
                  min="0"
                  max="100000"
                  v-model.number="limit"
                />
              </div>
              <div class="anx-form-actions">
                <button type="submit" class="anx-btn anx-btn--ghost anx-btn--sm" :disabled="busy">
                  保存预算
                </button>
              </div>
            </form>
          </article>
          <p class="anx-t-muted anx-t-sm">
            进入「项目仓库 → 查看代码 → 代码问答」选择模型。停用后不再接受新的推理请求。
          </p>
        </div>
      </PanelBlock>

      <form class="anx-panel" @submit.prevent="save" autocomplete="off">
        <div class="anx-panel__head">
          <div>
            <h2>添加兼容服务</h2>
          </div>
        </div>
        <div class="anx-panel__body anx-stack-4">
          <p class="anx-t-muted anx-t-sm">服务地址由部署者配置。切换地址会清空当前密钥。</p>
          <div class="anx-row-2 anx-wrap">
            <button
              type="button"
              :disabled="busy"
              v-for="e in endpoints"
              :key="e.url"
              class="anx-btn anx-btn--sm choice-btn"
              :class="e.url === url ? 'anx-btn--primary' : 'anx-btn--ghost'"
              :aria-pressed="e.url === url"
              @click="url = e.url"
            >
              {{ e.local ? '本地' : '外部' }} · {{ e.url }}
            </button>
          </div>
          <AlertBox v-if="remote" tone="warn" text="外部端点。获取列表会向该地址发送凭证，不会发送源码。" />
          <div class="anx-row-2 anx-wrap" v-if="policy">
            <button
              type="button"
              class="anx-btn anx-btn--sm choice-btn"
              :class="!credential ? 'anx-btn--primary' : 'anx-btn--ghost'"
              :aria-pressed="!credential"
              @click="credential = ''"
            >
              免密或新密钥
            </button>
            <button
              v-for="c in policy.credentials.filter((x) => x.enabled && x.endpoint === url)"
              :key="c.id"
              type="button"
              class="anx-btn anx-btn--sm choice-btn"
              :class="credential === c.id ? 'anx-btn--primary' : 'anx-btn--ghost'"
              :aria-pressed="credential === c.id"
              @click="credential = c.id"
            >
              {{ c.name }}
            </button>
          </div>
          <FieldInput
            v-if="!credential"
            v-model="key"
            label="API Key（可选）"
            type="password"
            autocomplete="new-password"
            :disabled="busy"
            placeholder="只写入，不回显"
          />
          <div>
            <button
              type="button"
              class="anx-btn anx-btn--ghost"
              :disabled="busy || !url"
              @click="discover"
            >
              测试连接并获取模型
            </button>
          </div>
          <div class="anx-field">
            <label class="anx-field__label" for="model-id">模型标识</label>
            <input
              id="model-id"
              class="anx-input"
              v-model.trim="model"
              required
              placeholder="例如 qwen-local"
              maxlength="128"
              list="available-models"
            />
            <datalist id="available-models">
              <option v-for="id in choices" :key="id" :value="id" />
            </datalist>
          </div>
          <div class="rates">
            <div class="anx-field">
              <label class="anx-field__label" for="model-input-price">输入单价</label>
              <input
                id="model-input-price"
                required
                type="number"
                min="0"
                max="100000"
                step="0.0001"
                class="anx-input"
                v-model.number="input"
              />
            </div>
            <div class="anx-field">
              <label class="anx-field__label" for="model-output-price">输出单价</label>
              <input
                id="model-output-price"
                required
                type="number"
                min="0"
                max="100000"
                step="0.0001"
                class="anx-input"
                v-model.number="output"
              />
            </div>
          </div>
          <div class="anx-field">
            <label class="anx-field__label" for="model-budget">累计预算（元）</label>
            <input
              id="model-budget"
              required
              type="number"
              min="0"
              max="100000"
              step="0.0001"
              class="anx-input"
              v-model.number="budget"
            />
          </div>
          <p class="anx-t-muted anx-t-xs">
            单价单位为元 / 百万 Token。本地免费可填 0，计费端点请按实际价格填写。金额仅为本地估算。
          </p>
          <div class="anx-form-actions">
            <button
              type="submit"
              class="anx-btn anx-btn--primary anx-btn--block"
              :disabled="busy || !url || !model"
            >
              <span v-if="busy" class="anx-btn__spinner" aria-hidden="true"></span>保存模型
            </button>
          </div>
        </div>
      </form>
    </div>
  </div>
</template>
<style scoped>
.controls {
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
}
.models-tabs {
  flex: 1;
  min-width: 0;
}
.controls > .anx-btn {
  flex: none;
}
.model-item {
  padding-top: 16px;
  border-top: 1px solid var(--border);
}
.model-item:first-of-type {
  padding-top: 0;
  border-top: 0;
}
.endpoint-tag {
  align-self: flex-start;
  max-width: 100%;
  white-space: normal;
  overflow-wrap: anywhere;
}
.budget-progress {
  width: 100%;
  height: 8px;
  accent-color: var(--acid);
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
.rates {
  display: grid;
  gap: 12px;
  grid-template-columns: 1fr 1fr;
}
@media (max-width: 540px) {
  .controls {
    flex-wrap: wrap;
  }
  .models-tabs {
    flex-basis: 100%;
  }
  .rates {
    grid-template-columns: 1fr;
  }
}
</style>
