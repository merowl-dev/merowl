<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { themeState, toggleTheme } from './design/vue/lib/theme'
import Icon from './design/vue/ui/Icon.vue'
import PageHead from './design/vue/ui/PageHead.vue'
import PanelBlock from './design/vue/ui/PanelBlock.vue'
import Badge from './design/vue/ui/Badge.vue'
import AlertBox from './design/vue/ui/AlertBox.vue'
import ToastHost from './design/vue/overlay/ToastHost.vue'

const state = ref<'checking' | 'online' | 'offline'>('checking')
const labels = { checking: '检查中…', online: '已连接', offline: '连接失败' }
const tones = { checking: 'neutral', online: 'ok', offline: 'danger' }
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
  <div class="health-page">
    <header class="anx-userbar">
      <div class="anx-userbar__inner">
        <div class="anx-brandbar">
          <span class="anx-brandbar__mark" aria-hidden="true">
            <img :src="dark ? '/logo-dark.svg' : '/logo.svg'" width="28" height="28" alt="" />
          </span>
          <div>
            <div class="anx-brandbar__name">Merowl</div>
            <span class="anx-brandbar__sub">开发环境 · 运行检查</span>
          </div>
        </div>
        <div class="anx-topbar__actions">
          <button
            type="button"
            class="anx-iconbtn"
            aria-label="切换主题"
            @click="toggleTheme({ origin: $event.currentTarget })"
          >
            <Icon :name="dark ? 'sun' : 'moon'" />
          </button>
        </div>
      </div>
    </header>

    <main class="health-main anx-stack-5">
      <PageHead
        title="运行检查"
        desc="检查管理界面能否连接 API。数据库、队列和模型连接需单独验证。"
      />
      <PanelBlock title="应用接口" subtitle="健康探测">
        <div class="anx-stack-4">
          <div class="anx-row-3 anx-wrap">
            <span class="anx-tag">GET /api/health/live</span>
            <span role="status" class="anx-push">
              <Badge :text="labels[state]" :tone="tones[state]" />
            </span>
          </div>
          <AlertBox
            v-if="state === 'offline'"
            tone="danger"
            text="请检查 API 服务是否启动，以及 /api 代理是否可用。"
          />
        </div>
      </PanelBlock>
      <div>
        <button
          type="button"
          class="anx-btn anx-btn--primary"
          :disabled="state === 'checking'"
          @click="refresh"
        >
          <Icon name="refresh" />重新检查
        </button>
      </div>
    </main>
    <ToastHost />
  </div>
</template>

<style scoped>
.health-page {
  min-height: 100dvh;
  background: var(--page);
}
.health-main {
  width: min(720px, calc(100% - 32px));
  margin: 40px auto 64px;
}
@media (max-width: 540px) {
  .health-main {
    margin-top: 24px;
  }
}
</style>
