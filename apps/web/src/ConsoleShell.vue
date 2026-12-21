<script setup lang="ts">
import { sourceOffer } from './source-offer'
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import type { Session, Workspace, Diagnostic } from '@merowl/contracts'
import { themeState, toggleTheme } from './design/vue/lib/theme'
import Icon from './design/vue/ui/Icon.vue'
import OverlayHost from './design/vue/overlay/OverlayHost.vue'
import { closeAllOverlays, overlayState } from './design/vue/overlay/manager'
import Models from './Models.vue'
import IssueHub from './IssueHub.vue'
import GithubHub from './GithubHub.vue'
import Bots from './Bots.vue'
import KnowledgeHub from './KnowledgeHub.vue'
import Repositories from './Repositories.vue'
import './design/css/shell.css'
import './prototype/brand.css'
import './prototype/prototype.css'
import './prototype/responsive.css'
const props = defineProps<{
  account: Session
  workspace?: Workspace
  spaces: Workspace[]
  permissions: string[]
  checks: Diagnostic[]
  busy: boolean
  message: string
}>()
const emit = defineEmits<{
  choose: [id: string]
  logout: []
  refresh: []
  reload: []
  error: [error: unknown]
}>()
const pages = {
  models: '模型与用量',
  home: '工作台',
  repos: '项目仓库',
  knowledge: '知识中心',
  bots: '机器人管理',
  github: 'GitHub 接入',
  issues: 'Issue 中心',
  diagnostics: '实例诊断',
  security: '账号安全',
}
type Page = keyof typeof pages
const page = ref<Page>(
  location.hash.startsWith('#bots/') ? 'bots' : location.hash.startsWith('#code/') ? 'repos' : 'home',
)
const roles = { owner: '所有者', admin: '管理员', maintainer: '维护者', developer: '开发者', viewer: '访客' }
const labels: Record<string, string> = {
  api: '应用接口',
  postgres: '数据库',
  redis: '任务队列',
  worker: '后台执行器',
  model: 'AI 模型',
}
const status = { ok: '正常', unavailable: '不可用', unknown: '未确认', unconfigured: '未配置' }
const dark = computed(() => themeState.value === 'dark')
const narrow = matchMedia('(max-width:1023px)')
const mobile = ref(narrow.matches),
  drawer = ref(false)
const menu = ref<'user' | 'spaces' | null>(null)
const toggle = ref<HTMLButtonElement>(),
  side = ref<HTMLElement>(),
  user = ref<HTMLButtonElement>(),
  selector = ref<HTMLButtonElement>()
function hide() {
  drawer.value = false
  menu.value = null
}
function openCode(hash: string) {
  navigate('repos')
  history.replaceState(null, '', location.pathname + location.search + hash)
}
function navigate(to: Page) {
  if (location.hash) history.replaceState(null, '', location.pathname + location.search)
  hide()
  page.value = to
  nextTick(() => document.querySelector('main')?.focus({ preventScroll: true }))
  window.scrollTo(0, 0)
}
function closePicker(button?: HTMLButtonElement) {
  menu.value = null
  button?.focus()
}
function signout() {
  hide()
  emit('logout')
}
function showUser() {
  menu.value = menu.value === 'user' ? null : 'user'
  if (menu.value) nextTick(() => side.value?.querySelector<HTMLButtonElement>('.fromBottom button')?.focus())
}
function pick(id: string) {
  navigate('home')
  emit('choose', id)
}
function resize() {
  mobile.value = narrow.matches
  hide()
}
function keydown(e: KeyboardEvent) {
  if (e.key !== 'Escape' || overlayState.entries.length) return
  if (menu.value) {
    const target = menu.value === 'user' ? user : selector
    menu.value = null
    target.value?.focus()
  } else if (drawer.value) {
    hide()
    nextTick(() => toggle.value?.focus())
  }
}
function outside(e: Event) {
  if (e.target instanceof Element && !e.target.closest('.popAnchor')) menu.value = null
}
watch(
  () => props.workspace?.id,
  () => {
    closeAllOverlays()
    navigate('home')
  },
)
watch(
  page,
  () => {
    document.title = pages[page.value] + ' · Merowl'
  },
  { immediate: true },
)
watch(drawer, (open) => {
  if (open) nextTick(() => side.value?.querySelector('button')?.focus())
})
onMounted(() => {
  document.addEventListener('keydown', keydown)
  document.addEventListener('pointerdown', outside)
  narrow.addEventListener('change', resize)
})
onUnmounted(() => {
  document.removeEventListener('keydown', keydown)
  document.removeEventListener('pointerdown', outside)
  narrow.removeEventListener('change', resize)
  document.title = 'Merowl · 管理后台'
})
const sourceUrl = sourceOffer(import.meta.env.VITE_MEROWL_SOURCE_URL)
</script>
<template>
  <div class="anx-shell studio console" :inert="overlayState.entries.length > 0">
    <aside ref="side" class="anx-shell__side" :class="{ 'is-open': drawer }" :inert="mobile && !drawer">
      <div class="anx-brandbar">
        <img :src="dark ? '/logo-dark.svg' : '/logo.svg'" width="36" height="36" alt="" />Merowl
        <button v-if="mobile" class="icon end" aria-label="关闭侧栏" @click="hide">
          <Icon name="close" />
        </button>
      </div>
      <div class="popAnchor">
        <button
          class="workspace"
          ref="selector"
          :aria-expanded="menu === 'spaces'"
          aria-label="切换工作空间"
          @click="menu = menu === 'spaces' ? null : 'spaces'"
        >
          <b>{{ workspace?.name.slice(0, 1) || '–' }}</b
          ><span class="spaceName">{{ workspace?.name || '选择工作空间' }}</span
          ><Icon name="layers" class="end" :size="16" />
        </button>
        <div v-if="menu === 'spaces'" class="picker" @keydown.esc.stop="closePicker(selector)">
          <button v-for="s in spaces" :key="s.id" :disabled="busy" @click="pick(s.id)">
            {{ s.name }}<Icon v-if="workspace?.id === s.id" class="end" name="check" />
          </button>
          <button :disabled="busy" @click="emit('reload')"><Icon name="refresh" />重新获取空间</button>
        </div>
      </div>
      <nav class="anx-sidenav" aria-label="主导航">
        <span class="anx-sidenav__label">工作空间</span>
        <button
          class="anx-sidenav__item"
          :aria-current="page === 'home' ? 'page' : undefined"
          @click="navigate('home')"
        >
          <Icon name="dashboard" />工作台
        </button>
        <button
          v-if="permissions.includes('project.read')"
          class="anx-sidenav__item"
          :aria-current="page === 'repos' ? 'page' : undefined"
          @click="navigate('repos')"
        >
          <Icon name="folder" />项目仓库
        </button>
        <button
          v-if="permissions.includes('repository.connect')"
          class="anx-sidenav__item"
          :aria-current="page === 'knowledge' ? 'page' : undefined"
          @click="navigate('knowledge')"
        >
          <Icon name="database" />知识中心
        </button>
        <button
          v-if="permissions.includes('repository.connect')"
          class="anx-sidenav__item"
          :aria-current="page === 'bots' ? 'page' : undefined"
          @click="navigate('bots')"
        >
          <Icon name="terminal" />机器人管理
        </button>
        <button
          v-if="permissions.includes('repository.connect')"
          class="anx-sidenav__item"
          :aria-current="page === 'github' ? 'page' : undefined"
          @click="navigate('github')"
        >
          <Icon name="globe" />GitHub 接入
        </button>
        <button
          v-if="permissions.includes('repository.connect')"
          class="anx-sidenav__item"
          :aria-current="page === 'issues' ? 'page' : undefined"
          @click="navigate('issues')"
        >
          <Icon name="list" />Issue 中心
        </button>
        <span class="anx-sidenav__label groupTitle">管理</span>
        <button
          v-if="permissions.includes('credential.manage')"
          class="anx-sidenav__item"
          :aria-current="page === 'models' ? 'page' : undefined"
          @click="navigate('models')"
        >
          <Icon name="zap" />模型与用量
        </button>
        <button
          v-if="account.systemAdmin"
          class="anx-sidenav__item"
          :aria-current="page === 'diagnostics' ? 'page' : undefined"
          @click="navigate('diagnostics')"
        >
          <Icon name="activity" />实例诊断
        </button>
        <button
          class="anx-sidenav__item"
          :aria-current="page === 'security' ? 'page' : undefined"
          @click="navigate('security')"
        >
          <Icon name="shield" />账号安全
        </button>
        <a
          v-if="sourceUrl"
          :href="sourceUrl"
          class="anx-sidenav__item"
          target="_blank"
          rel="noopener noreferrer"
          >获取源码</a
        >
      </nav>
      <div class="popAnchor">
        <div v-if="menu === 'user'" class="picker fromBottom" @keydown.esc.stop="closePicker(user)">
          <button @click="navigate('security')"><Icon name="key" />管理密码</button>
          <button :disabled="busy" @click="signout"><Icon name="logout" />退出登录</button>
        </div>
        <button
          class="profile"
          ref="user"
          aria-label="用户菜单"
          :aria-expanded="menu === 'user'"
          @click="showUser"
        >
          <b>{{ account.login.slice(0, 2).toUpperCase() }}</b>
          <span class="spaceName"
            >{{ account.login }}<small>{{ workspace ? roles[workspace.role] : '无空间授权' }}</small></span
          ><Icon name="more" class="end" />
        </button>
      </div>
    </aside>
    <button class="anx-shell__scrim" tabindex="-1" aria-label="收起菜单" @click="hide"></button>
    <div class="anx-shell__main" :inert="drawer">
      <header class="anx-topbar">
        <button v-if="mobile" ref="toggle" class="icon" aria-label="打开菜单" @click="drawer = true">
          <Icon name="menu" />
        </button>
        <span class="spaceName">{{ workspace?.name || 'Merowl' }}</span
        ><span class="faint">/</span><strong>{{ pages[page] }}</strong>
        <div class="tools end">
          <a href="/?health" aria-label="运行检查" title="运行检查" class="icon"><Icon name="activity" /></a>
          <button class="icon" aria-label="切换主题" @click="toggleTheme({ origin: $event.currentTarget })">
            <Icon :name="dark ? 'sun' : 'moon'" />
          </button>
        </div>
      </header>
      <main class="content" tabindex="-1">
        <div v-if="message" role="alert" class="error">
          {{ message }} <button class="link" @click="emit('reload')">重新加载</button>
        </div>
        <div class="pageHeading">
          <h1>{{ pages[page] }}</h1>
          <button v-if="page === 'diagnostics'" class="secondary" :disabled="busy" @click="emit('refresh')">
            <Icon name="refresh" />刷新诊断
          </button>
        </div>
        <section v-if="page === 'home'" class="welcome panel box">
          <div class="stack">
            <small>MEROWL / {{ workspace ? roles[workspace.role] : '无空间授权' }}</small>
            <h2>你好，{{ account.login }}</h2>
            <p>
              {{
                workspace
                  ? '从一个已授权的本地 Git 仓库开始。Merowl 只索引固定提交，不会更改工作区。'
                  : '暂无可访问的工作空间，请联系管理员或重新获取空间。'
              }}
            </p>
            <button class="anx-btn primary" v-if="workspace" @click="navigate('repos')">
              <Icon name="folder" />管理项目仓库
            </button>
            <button class="secondary" v-else @click="emit('reload')">重新获取空间</button>
          </div>
          <img :src="dark ? '/logo-dark.svg' : '/logo.svg'" width="132" height="132" alt="" />
        </section>
        <Models
          v-if="workspace && page === 'models' && permissions.includes('credential.manage')"
          :space="workspace.id"
          :key="workspace.id"
          @error="(e) => emit('error', e)"
        />
        <IssueHub
          v-if="workspace && page === 'issues' && permissions.includes('repository.connect')"
          :key="workspace.id"
          :space="workspace.id"
          @open="openCode"
          @github="navigate('github')"
          @error="(e) => emit('error', e)"
        />
        <GithubHub
          v-if="workspace && page === 'github' && permissions.includes('repository.connect')"
          :key="workspace.id"
          :space="workspace.id"
          @error="(e) => emit('error', e)"
          @bots="navigate('bots')"
          @repos="navigate('repos')"
        />
        <Bots
          v-if="workspace && page === 'bots' && permissions.includes('repository.connect')"
          :key="workspace.id"
          :space="workspace.id"
          @error="(e) => emit('error', e)"
        />
        <KnowledgeHub
          v-if="workspace && page === 'knowledge' && permissions.includes('repository.connect')"
          :key="workspace.id"
          :space="workspace.id"
          @error="(e) => emit('error', e)"
          @open="openCode"
        />
        <Repositories
          v-if="workspace && (page === 'repos' || page === 'home')"
          :key="workspace.id + page"
          :workspace="workspace"
          :compact="page === 'home'"
          :connect="permissions.includes('repository.connect')"
          @error="(e) => emit('error', e)"
        />
        <section v-if="page === 'diagnostics' && account.systemAdmin" class="panel box stack">
          <h2>服务状态</h2>
          <div class="row" v-for="c in checks" :key="c.name">
            <Icon name="server" />{{ labels[c.name] || c.name
            }}<span
              class="badge end"
              :class="{ done: c.status === 'ok', failed: c.status === 'unavailable' }"
              >{{ status[c.status] }}</span
            >
          </div>
          <small>执行器登记状态不代表队列任务已完成。</small>
        </section>
        <section v-if="page === 'security'" class="security stack">
          <p>
            {{ account.login }} · 本次会话最晚于
            {{ new Date(account.expiresAt).toLocaleString('zh-CN') }} 到期
          </p>
          <slot name="security" />
        </section>
      </main>
    </div>
  </div>
  <OverlayHost />
</template>
<style scoped>
.popAnchor {
  position: relative;
}
.popAnchor button.profile {
  width: 100%;
}
.popAnchor button.workspace {
  width: calc(100% - 30px);
}
.picker {
  position: absolute;
  z-index: 2;
  top: 100%;
  left: 10px;
  right: 10px;
  border: 1px solid var(--border);
  background: var(--surface);
  padding: 5px;
  border-radius: 10px;
  box-shadow: var(--shadow-pop);
  max-height: 42vh;
  overflow: auto;
}
.picker.fromBottom {
  top: auto;
  bottom: 100%;
}
.picker button {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 10px;
  text-align: left;
  overflow-wrap: anywhere;
  border-radius: 6px;
}
.picker button:hover {
  background: var(--soft);
}
.groupTitle {
  margin-top: 24px;
}
.welcome {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 22px;
  padding: 32px;
  margin-bottom: 24px;
  background: linear-gradient(112deg, var(--surface), var(--soft));
}
.welcome h2 {
  font-size: 27px;
}
.welcome small {
  color: var(--purple-text);
  letter-spacing: 0.05em;
}
.welcome img {
  margin-right: 5%;
}
.error {
  color: var(--danger);
  margin-bottom: 18px;
}
.security {
  max-width: 560px;
}
.anx-topbar strong {
  white-space: nowrap;
}
@media (max-width: 680px) {
  .welcome {
    padding: 20px;
  }
  .welcome h2 {
    font-size: 22px;
  }
  .welcome img {
    display: none;
  }
}
</style>
