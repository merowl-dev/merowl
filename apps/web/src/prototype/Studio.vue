<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { themeState, toggleTheme } from '../design/vue/lib/theme'
import { openModal, overlayState } from '../design/vue/overlay/manager'
import ToastHost from '../design/vue/overlay/ToastHost.vue'
import OverlayHost from '../design/vue/overlay/OverlayHost.vue'
import Glyph from './Glyph.vue'
import Board from './Board.vue'
import Screens from './Screens.vue'
import Dialog from './Dialog.vue'
import { pages, type Page } from './model'
import { ui, t, en, go, pending } from './state'
import light from './logo.svg?raw'
import dark from './logo-dark.svg?raw'

const groups: { label: string; keys: Page[] }[] = [
  { label: '工作空间|Workspace', keys: ['home', 'repos', 'bots', 'tasks'] },
  { label: '研发协作|Development', keys: ['issues', 'prs', 'knowledge'] },
  { label: '智能服务|Intelligence', keys: ['models', 'lab'] },
]
const small = window.matchMedia('(max-width:1023px)')
const mobile = ref(small.matches),
  expanded = ref(false)
const menu = ref<HTMLButtonElement>(),
  side = ref<HTMLElement>()
const overlay = computed(() => overlayState.entries.length > 0)
function resize() {
  mobile.value = small.matches
  expanded.value = false
}
function reset() {
  window.location.reload()
}
function nav(page: Page) {
  go(page)
  expanded.value = false
}
function pop(kind: string) {
  if (overlay.value) return
  const opener = document.activeElement
  openModal(Dialog, { kind })
  const release = watch(overlay, (opened) => {
    if (opened) return
    release()
    nextTick(() => {
      if (opener instanceof HTMLElement && opener.isConnected && !opener.closest('[inert]'))
        opener.focus()
      else document.querySelector('main')?.focus()
    })
  })
}
function keyboard(e: KeyboardEvent) {
  if (overlay.value) return
  if (e.key === 'Escape' && expanded.value) {
    expanded.value = false
    nextTick(() => menu.value?.focus())
  }
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
    e.preventDefault()
    pop('search')
  }
}
watch(expanded, (v) => {
  if (v) nextTick(() => side.value?.querySelector('button')?.focus())
})
watch(
  [en, () => ui.page],
  () => {
    document.documentElement.lang = en.value ? 'en' : 'zh-CN'
    document.title = 'Merowl · ' + t(pages[ui.page][1])
    expanded.value = false
  },
  { immediate: true },
)
watch(
  () => ui.page,
  () => nextTick(() => document.querySelector('main')?.focus({ preventScroll: true })),
)
onMounted(() => {
  document.addEventListener('keydown', keyboard)
  small.addEventListener('change', resize)
})
onUnmounted(() => {
  document.removeEventListener('keydown', keyboard)
  small.removeEventListener('change', resize)
})
</script>
<template>
  <div class="anx-shell studio" :inert="overlay">
    <aside
      ref="side"
      class="anx-shell__side"
      :class="{ 'is-open': expanded }"
      :inert="mobile && !expanded"
    >
      <div class="anx-brandbar">
        <span class="owl" v-html="themeState === 'dark' ? dark : light"></span>Merowl
        <button v-if="mobile" class="icon end" :aria-label="t('关闭|Close')" @click="expanded = false">
          <Glyph name="close" />
        </button>
      </div>
      <button class="workspace" @click="pop('workspace')">
        <b>M</b><span class="spaceName">{{ ui.workspace }}</span
        ><Glyph name="down" :size="15" class="end" />
      </button>
      <nav class="anx-sidenav" :aria-label="t('主导航|Navigation')">
        <div v-for="g in groups" :key="g.label" class="anx-sidenav__group">
          <span class="anx-sidenav__label">{{ t(g.label) }}</span>
          <button
            v-for="key in g.keys"
            :key="key"
            class="anx-sidenav__item"
            :aria-current="ui.page === key ? 'page' : undefined"
            @click="nav(key)"
          >
            <Glyph :name="pages[key][0]" />{{ t(pages[key][1])
            }}<small v-if="key === 'tasks' && pending.length" class="count end">{{
              pending.length
            }}</small>
          </button>
        </div>
      </nav>
      <button class="settingsLink" @click="nav('settings')">
        <Glyph name="sliders" />{{ t('设置与诊断|Settings') }}
      </button>
      <button class="profile" @click="pop('profile')">
        <b>DO</b
        ><span
          >Demo Owner<small>{{ t('工作空间所有者|Workspace owner') }}</small></span
        ><Glyph name="more" class="end" />
      </button>
    </aside>
    <button
      class="anx-shell__scrim"
      tabindex="-1"
      :aria-label="t('收起菜单|Dismiss')"
      @click="expanded = false"
    ></button>
    <div class="anx-shell__main" :inert="expanded">
      <header class="anx-topbar">
        <button
          ref="menu"
          v-if="mobile"
          class="icon"
          :aria-label="t('打开菜单|Menu')"
          @click="expanded = true"
        >
          <Glyph name="menu" />
        </button>
        <span class="crumb"><Glyph :name="pages[ui.page][0]" />{{ t(pages[ui.page][1]) }}</span>
        <span class="simulation">{{ t('模拟数据|Demo') }}</span>
        <div class="tools end">
          <button class="searchkey" @click="pop('search')" :aria-label="t('搜索|Search')">
            <Glyph name="search" :size="16" /><span>{{ t('搜索…|Search…') }}</span
            ><kbd>Ctrl K</kbd>
          </button>
          <button class="icon" aria-label="中文 / English" @click="en = !en">
            {{ en ? '中' : 'EN' }}
          </button>
          <button
            class="icon"
            :aria-label="t('切换主题|Theme')"
            @click="toggleTheme({ origin: $event.currentTarget, silent: true })"
          >
            <Glyph :name="themeState === 'light' ? 'moon' : 'sun'" />
          </button>
          <button class="icon" :aria-label="t('通知|Notifications')" @click="pop('notices')">
            <Glyph name="bell" /><i v-if="ui.notify && pending.length"></i>
          </button>
        </div>
      </header>
      <main class="content" tabindex="-1">
        <Board v-if="ui.page === 'home'" @open="pop" />
        <Screens v-else :key="ui.page + ui.current" @reset="reset" @open="pop" />
      </main>
    </div>
  </div>
  <OverlayHost /><ToastHost />
</template>
