import { ref, computed, watch, type Ref } from 'vue'
import type { Model, Bot, Endpoint } from '@merowl/contracts'
import { request } from './session'
export function botChoice(
  api: string,
  task: 'ask' | 'analysis',
  models: Ref<Model[]>,
  endpoints: Ref<Endpoint[]>,
  selected: Ref<string>,
  knowledge: Ref<boolean>,
) {
  const bot = ref<Bot>(),
    using = ref(false)
  const available = computed(
    () =>
      !!bot.value?.enabled &&
      bot.value.permissions[task] &&
      models.value.some(
        (m) =>
          m.id === bot.value?.modelId &&
          (bot.value.permissions.remote || endpoints.value.some((e) => e.local && e.url === m.endpoint)),
      ),
  )
  const active = computed(() => (using.value ? bot.value : undefined))
  const refId = computed(() =>
    active.value ? { id: active.value.id, version: active.value.version } : undefined,
  )
  watch(active, (b) => {
    if (b) {
      selected.value = b.modelId
      knowledge.value = b.permissions.knowledge
    }
  })
  async function loadBot() {
    const [base, path] = api.split('/repositories/')
    const response = await request<{ items: Bot[] }>(base + '/bots')
    bot.value = response.items.find((b) => b.repoIds.includes(path?.split('/')[0] ?? ''))
  }
  return { bot, using, available, activeBot: active, refId, loadBot }
}
