<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { themeState, toggleTheme } from './design/vue/lib/theme'
import ToastHost from './design/vue/overlay/ToastHost.vue'

const state = ref<'checking' | 'online' | 'offline'>('checking')
const labels = { checking: '检查中…', online: '已连接', offline: '连接失败' }
const dark = computed(() => themeState.value === 'dark')
async function refresh() {
  state.value = 'checking'
  try {
    const res = await fetch('/api/health/live', { signal: AbortSignal.timeout(5000), cache: 'no-store' })
    const body = await res.json()
    state.value = res.ok && body.service === 'merowl-api' && body.status === 'ok' ? 'online' : 'offline'
  } catch {
    state.value = 'offline'
  }
}
onMounted(refresh)
</script>

<template>
  <header>
    <div><img :src="dark ? '/logo-dark.svg' : '/logo.svg'" alt="" width="38" height="38">Merowl</div>
    <button class="anx-btn" @click="toggleTheme({ origin: $event.currentTarget })">切换至{{ dark ? '浅' : '深' }}色</button>
  </header>
  <main>
    <small>Merowl / 开发环境</small>
    <h1>运行检查</h1>
    <p>检查管理界面能否连接 API。数据库、队列和模型连接需单独验证。</p>
    <section aria-label="接口状态">
      <div><strong>应用接口</strong><code>GET /api/health/live</code></div>
      <b role="status" :class="state">{{ labels[state] }}</b>
    </section>
    <p v-if="state === 'offline'">请检查 API 服务是否启动，以及 /api 代理是否可用。</p>
    <button class="anx-btn anx-btn--primary" :disabled="state === 'checking'" @click="refresh">重新检查</button>
  </main>
  <ToastHost />
</template>

<style scoped>
header, section, header div { display:flex; align-items:center; justify-content:space-between; gap:10px }
header { padding:14px 5%; border-bottom:1px solid var(--border); background:var(--surface) }
header div { font-size:22px; font-weight:700; letter-spacing:-.6px }
main { width:min(670px,90%); margin:11vh auto }
small { font-weight:600; color:var(--acid) }
h1 { margin:14px 0 10px; font-size:32px }
p, code { color:var(--muted-text); font-size:14px; line-height:1.7 }
section { margin:32px 0 20px; padding:20px; border:1px solid var(--border); border-radius:12px; background:var(--surface); flex-wrap:wrap }
code { display:block; font-family:var(--font-mono); margin-top:6px; font-size:13px }
.online { color:var(--ok-ink) }
.offline { color:var(--danger) }
main button.anx-btn { background:var(--acid); color:var(--on-acid) }
main button:hover { filter:brightness(.93) }
</style>
