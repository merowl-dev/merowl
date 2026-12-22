<script setup lang="ts">
import { sourceOffer } from './source-offer'
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import type { Session, Workspace, Diagnostic } from '@merowl/contracts'
import { themeState, toggleTheme } from './design/vue/lib/theme'
import Icon from './design/vue/ui/Icon.vue'
import PageHead from './design/vue/ui/PageHead.vue'
import PanelBlock from './design/vue/ui/PanelBlock.vue'
import AlertBox from './design/vue/ui/AlertBox.vue'
import Badge from './design/vue/ui/Badge.vue'
import SelectMenu from './design/vue/ui/SelectMenu.vue'
import UserAvatar from './design/vue/ui/UserAvatar.vue'
import OverlayHost from './design/vue/overlay/OverlayHost.vue'
import { closeAllOverlays, overlayState } from './design/vue/overlay/manager'
import Models from './Models.vue'
import IssueHub from './IssueHub.vue'
import PrHub from './PrHub.vue'
import GithubHub from './GithubHub.vue'
import Bots from './Bots.vue'
import KnowledgeHub from './KnowledgeHub.vue'
import Repositories from './Repositories.vue'
import './design/css/shell.css'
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
  pulls: 'PR 审查',
  diagnostics: '实例诊断',
  security: '账号安全',
}
type Page = keyof typeof pages
const page = ref<Page>(
  location.hash.startsWith('#bots/') ? 'bots' : location.hash.startsWith('#code/') ? 'repos' : 'home',
)
const descriptions: Partial<Record<Page, string>> = {
  home: '从一个已授权的本地 Git 仓库开始。Merowl 只索引固定提交，不会更改工作区。',
  repos: '管理已授权的本地 Git 仓库，并进入代码浏览、模块图谱与知识整理。',
  knowledge: '整理代码库中可复用的结论、证据与待确认事项。',
  bots: '配置自动值守与问答机器人，明确范围与安全边界。',
  github: '将仓库分析结果与真实的 GitHub 协作流程连接起来。',
  issues: '从代码与仓库上下文中整理、评估和发布 Issue。',
  pulls: '手动审查显式关联的 PR，核对改动证据、测试缺口与合入风险，仅生成本地报告。',
  models: '管理模型凭据、路由策略与用量限制。',
  diagnostics: '查看实例各服务的实时检查结果。',
}
const roles: Record<string, string> = {
  owner: '所有者',
  admin: '管理员',
  maintainer: '维护者',
  developer: '开发者',
  viewer: '访客',
}
const labels: Record<string, string> = {
  api: '应用接口',
  postgres: '数据库',
  redis: '任务队列',
  worker: '后台执行器',
  model: 'AI 模型',
}
const status: Record<string, string> = {
  ok: '正常',
  unavailable: '不可用',
  unknown: '未确认',
  unconfigured: '未配置',
}
const statusTone: Record<string, string> = {
  ok: 'ok',
  unavailable: 'danger',
  unknown: 'neutral',
  unconfigured: 'warn',
}
const dark = computed(() => themeState.value === 'dark')
const narrow = matchMedia('(max-width:1023px)')
const mobile = ref(narrow.matches),
  drawer = ref(false)
const toggle = ref<HTMLButtonElement>(),
  side = ref<HTMLElement>(),
  nav = ref<HTMLElement>()
/* 侧栏选中实底由滑动指示层承担（与鉴枢 SegmentedControl 的滑块同一模式）：
   切换菜单时从旧项平滑滑到新项；几何按实际按钮测量，首帧只定位不播动画。 */
const glide = ref<{ x: number; y: number; w: number; h: number } | null>(null)
const glideReady = ref(false)
const glideStyle = computed(() => {
  const g = glide.value
  if (!g) return undefined
  return { width: `${g.w}px`, height: `${g.h}px`, transform: `translate(${g.x}px, ${g.y}px)` }
})
const spaceOptions = computed(() => props.spaces.map((s) => ({ value: s.id, label: s.name })))
const pageDesc = computed(() => {
  if (page.value === 'security')
    return `${props.account.login} · 本次会话最晚于 ${new Date(props.account.expiresAt).toLocaleString('zh-CN')} 到期`
  return descriptions[page.value] || ''
})
function hide() {
  drawer.value = false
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
function signout() {
  hide()
  emit('logout')
}
function pick(id: string) {
  if (id === props.workspace?.id) return
  navigate('home')
  emit('choose', id)
}
function measureGlide(): boolean {
  const box = nav.value
  if (!box) return false
  const active = box.querySelector<HTMLElement>('.sidenav-btn[aria-current="page"]')
  if (!active) {
    glide.value = null
    return false
  }
  const b = box.getBoundingClientRect()
  const r = active.getBoundingClientRect()
  if (!r.width || !r.height) return false
  glide.value = { x: r.left - b.left, y: r.top - b.top + box.scrollTop, w: r.width, h: r.height }
  return true
}
function remeasureGlide() {
  nextTick(() => {
    measureGlide()
  })
}
function resize() {
  mobile.value = narrow.matches
  hide()
  remeasureGlide()
}
function keydown(e: KeyboardEvent) {
  if (e.key !== 'Escape' || overlayState.entries.length) return
  if (drawer.value) {
    hide()
    nextTick(() => toggle.value?.focus())
  }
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
  if (open) {
    nextTick(() => side.value?.querySelector('button')?.focus())
    remeasureGlide()
  }
})
watch([page, () => props.workspace?.id, () => props.permissions.join('|'), () => props.account.systemAdmin], remeasureGlide)
onMounted(async () => {
  document.addEventListener('keydown', keydown)
  narrow.addEventListener('change', resize)
  await nextTick()
  let attempts = 0
  const tryMeasure = () => {
    if (measureGlide()) {
      requestAnimationFrame(() => {
        glideReady.value = true
      })
      return
    }
    if (attempts++ < 60) requestAnimationFrame(tryMeasure)
  }
  tryMeasure()
  void document.fonts.ready.then(() => remeasureGlide())
})
onUnmounted(() => {
  document.removeEventListener('keydown', keydown)
  narrow.removeEventListener('change', resize)
  document.title = 'Merowl · 管理后台'
})
const sourceUrl = sourceOffer(import.meta.env.VITE_MEROWL_SOURCE_URL)
</script>
<template>
  <div class="anx-shell" :inert="overlayState.entries.length > 0">
    <aside
      id="shell-side"
      ref="side"
      class="anx-shell__side"
      :class="{ 'is-open': drawer }"
      :inert="mobile && !drawer"
    >
      <div class="anx-brandbar">
        <span class="anx-brandbar__mark" aria-hidden="true">
          <img :src="dark ? '/logo-dark.svg' : '/logo.svg'" width="28" height="28" alt="" />
        </span>
        <div>
          <div class="anx-brandbar__name">Merowl</div>
          <span class="anx-brandbar__sub">代码情报与知识协作</span>
        </div>
        <button
          v-if="mobile"
          type="button"
          class="anx-iconbtn anx-push"
          aria-label="关闭侧栏"
          @click="hide"
        >
          <Icon name="close" />
        </button>
      </div>

      <nav
        ref="nav"
        class="anx-sidenav"
        :class="{ 'is-glide-ready': glideReady }"
        aria-label="主导航"
      >
        <span
          v-show="glide"
          class="sidenav-glide"
          :style="glideStyle"
          aria-hidden="true"
        ></span>
        <div class="anx-sidenav__group">
          <span class="anx-sidenav__label">工作空间</span>
          <div class="space-picker">
            <SelectMenu
              :model-value="workspace?.id || ''"
              :options="spaceOptions"
              :disabled="busy"
              placeholder="选择工作空间"
              aria-label="切换工作空间"
              @update:model-value="pick"
            />
            <button
              type="button"
              class="anx-btn anx-btn--quiet anx-btn--sm space-reload"
              :disabled="busy"
              @click="emit('reload')"
            >
              <Icon name="refresh" />重新获取空间
            </button>
          </div>
        </div>
        <div class="anx-sidenav__group">
          <span class="anx-sidenav__label">工作区</span>
          <button
            type="button"
            class="anx-sidenav__item sidenav-btn"
            :aria-current="page === 'home' ? 'page' : undefined"
            @click="navigate('home')"
          >
            <Icon name="dashboard" />工作台
          </button>
          <button
            v-if="permissions.includes('project.read')"
            type="button"
            class="anx-sidenav__item sidenav-btn"
            :aria-current="page === 'repos' ? 'page' : undefined"
            @click="navigate('repos')"
          >
            <Icon name="folder" />项目仓库
          </button>
          <button
            v-if="permissions.includes('repository.connect')"
            type="button"
            class="anx-sidenav__item sidenav-btn"
            :aria-current="page === 'knowledge' ? 'page' : undefined"
            @click="navigate('knowledge')"
          >
            <Icon name="database" />知识中心
          </button>
          <button
            v-if="permissions.includes('repository.connect')"
            type="button"
            class="anx-sidenav__item sidenav-btn"
            :aria-current="page === 'bots' ? 'page' : undefined"
            @click="navigate('bots')"
          >
            <Icon name="terminal" />机器人管理
          </button>
          <button
            v-if="permissions.includes('repository.connect')"
            type="button"
            class="anx-sidenav__item sidenav-btn"
            :aria-current="page === 'github' ? 'page' : undefined"
            @click="navigate('github')"
          >
            <Icon name="globe" />GitHub 接入
          </button>
          <button
            v-if="permissions.includes('repository.connect')"
            type="button"
            class="anx-sidenav__item sidenav-btn"
            :aria-current="page === 'issues' ? 'page' : undefined"
            @click="navigate('issues')"
          >
            <Icon name="list" />Issue 中心
          </button>
          <button
            v-if="permissions.includes('repository.connect')"
            type="button"
            class="anx-sidenav__item sidenav-btn"
            :aria-current="page === 'pulls' ? 'page' : undefined"
            @click="navigate('pulls')"
          >
            <Icon name="code" />PR 审查
          </button>
        </div>
        <div class="anx-sidenav__group">
          <span class="anx-sidenav__label">管理</span>
          <button
            v-if="permissions.includes('credential.manage')"
            type="button"
            class="anx-sidenav__item sidenav-btn"
            :aria-current="page === 'models' ? 'page' : undefined"
            @click="navigate('models')"
          >
            <Icon name="zap" />模型与用量
          </button>
          <button
            v-if="account.systemAdmin"
            type="button"
            class="anx-sidenav__item sidenav-btn"
            :aria-current="page === 'diagnostics' ? 'page' : undefined"
            @click="navigate('diagnostics')"
          >
            <Icon name="activity" />实例诊断
          </button>
          <button
            type="button"
            class="anx-sidenav__item sidenav-btn"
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
            ><Icon name="code" />获取源码</a
          >
        </div>
      </nav>

      <div class="anx-shell__sidefoot">
        <div class="side-card">
          <div class="side-user">
            <span class="side-avatar" aria-hidden="true">
              <UserAvatar
                :user="{
                  id: account.login,
                  name: account.login,
                  initials: account.login.slice(0, 2).toUpperCase(),
                }"
              />
            </span>
            <div class="side-user__meta">
              <div class="side-user__name">{{ account.login }}</div>
              <div class="side-user__role">
                {{ workspace ? roles[workspace.role] : '无空间授权' }}
              </div>
            </div>
          </div>
          <div class="side-actions">
            <button
              type="button"
              class="anx-btn anx-btn--ghost anx-btn--sm side-action"
              @click="navigate('security')"
            >
              <Icon name="key" />管理密码
            </button>
            <button
              type="button"
              class="anx-btn anx-btn--danger-quiet anx-btn--sm side-action"
              :disabled="busy"
              @click="signout"
            >
              <Icon name="logout" />退出登录
            </button>
          </div>
        </div>
      </div>
    </aside>
    <button
      class="anx-shell__scrim"
      type="button"
      tabindex="-1"
      aria-label="收起菜单"
      @click="hide"
    ></button>

    <div class="anx-shell__main" :inert="drawer">
      <header class="anx-topbar">
        <button
          ref="toggle"
          type="button"
          class="anx-iconbtn anx-mobile-nav-toggle"
          aria-label="打开侧栏"
          :aria-expanded="drawer"
          aria-controls="shell-side"
          @click="drawer = true"
        >
          <Icon name="menu" />
        </button>
        <div class="anx-topbar__crumbs">
          <span class="anx-topbar__crumb">{{ workspace?.name || 'Merowl' }}</span>
          <span class="anx-topbar__crumb" aria-hidden="true">/</span>
          <span class="anx-topbar__title">{{ pages[page] }}</span>
        </div>
        <div class="anx-topbar__actions">
          <a
            href="/?health"
            aria-label="运行检查"
            title="运行检查"
            class="anx-iconbtn"
            target="_blank"
            rel="noopener"
          >
            <Icon name="activity" />
          </a>
          <button
            type="button"
            class="anx-iconbtn"
            aria-label="切换主题"
            @click="toggleTheme({ origin: $event.currentTarget })"
          >
            <Icon :name="dark ? 'sun' : 'moon'" />
          </button>
        </div>
      </header>

      <main class="anx-shell__body" tabindex="-1">
        <div class="anx-shell__inner anx-stack-4">
          <PageHead :title="pages[page]" :desc="pageDesc">
            <template v-if="page === 'diagnostics'" #actions>
              <button
                type="button"
                class="anx-btn anx-btn--ghost"
                :disabled="busy"
                @click="emit('refresh')"
              >
                <Icon name="refresh" />刷新诊断
              </button>
            </template>
          </PageHead>

          <AlertBox v-if="message" tone="danger">
            <span>{{ message }}</span>
            <button
              type="button"
              class="anx-btn anx-btn--quiet anx-btn--sm"
              style="margin-left: 8px; vertical-align: middle"
              @click="emit('reload')"
            >
              重新加载
            </button>
          </AlertBox>

          <section v-if="page === 'home'" class="anx-panel home-hero">
            <div class="anx-panel__body home-hero__body">
              <div class="anx-stack-3 home-hero__copy">
                <div class="anx-row-2 anx-wrap">
                  <span class="anx-badge anx-badge--brand">MEROWL</span>
                  <span class="anx-tag">{{ workspace ? roles[workspace.role] : '无空间授权' }}</span>
                </div>
                <h2 class="anx-t-h1">你好，{{ account.login }}</h2>
                <p class="anx-t-muted anx-measure">
                  {{
                    workspace
                      ? '从一个已授权的本地 Git 仓库开始。Merowl 只索引固定提交，不会更改工作区。'
                      : '暂无可访问的工作空间，请联系管理员或重新获取空间。'
                  }}
                </p>
                <div class="anx-row-3 anx-wrap">
                  <button
                    v-if="workspace"
                    type="button"
                    class="anx-btn anx-btn--primary"
                    @click="navigate('repos')"
                  >
                    <Icon name="folder" />管理项目仓库
                  </button>
                  <button v-else type="button" class="anx-btn anx-btn--ghost" @click="emit('reload')">
                    <Icon name="refresh" />重新获取空间
                  </button>
                </div>
              </div>
              <img
                class="home-hero__logo"
                :src="dark ? '/logo-dark.svg' : '/logo.svg'"
                width="132"
                height="132"
                alt=""
              />
            </div>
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
          <PrHub
            v-if="workspace && page === 'pulls' && permissions.includes('repository.connect')"
            :key="workspace.id"
            :space="workspace.id"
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

          <PanelBlock
            v-if="page === 'diagnostics' && account.systemAdmin"
            title="服务状态"
            subtitle="执行器登记状态不代表队列任务已完成。"
            tight
          >
            <div class="anx-table-wrap">
              <table class="anx-table">
                <tbody>
                  <tr v-for="c in checks" :key="c.name">
                    <td>
                      <span class="anx-cell-main">
                        <Icon name="server" :size="17" />
                        <span class="anx-cell-title">{{ labels[c.name] || c.name }}</span>
                      </span>
                    </td>
                    <td class="diag-status">
                      <Badge :text="status[c.status] || c.status" :tone="statusTone[c.status] || 'neutral'" />
                    </td>
                  </tr>
                  <tr v-if="!checks.length">
                    <td colspan="2" class="anx-t-muted">暂无诊断数据。</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </PanelBlock>

          <PanelBlock v-if="page === 'security'" title="密码与会话" subtitle="更改密码后将退出当前会话">
            <slot name="security" />
          </PanelBlock>
        </div>
      </main>
    </div>
  </div>
  <OverlayHost />
</template>
<style scoped>
/* 仅重置原生按钮外观；用 :where 降低优先级，让 .anx-sidenav__item 的悬浮样式
   正常生效。选中实底由滑动指示层承担（与鉴枢 SegmentedControl 滑块同一模式）。 */
:where(.sidenav-btn) {
  width: 100%;
  border: 0;
  background: none;
  text-align: left;
  cursor: pointer;
}
.anx-sidenav {
  position: relative;
}
.sidenav-glide {
  position: absolute;
  top: 0;
  left: 0;
  z-index: 0;
  border-radius: var(--r);
  background: var(--acid);
  opacity: 0;
  pointer-events: none;
  will-change: transform;
}
.is-glide-ready .sidenav-glide {
  opacity: 1;
  transition:
    transform calc(var(--t) * 1.4) var(--ease),
    height calc(var(--t) * 1.4) var(--ease);
}
.sidenav-btn {
  position: relative;
  z-index: 1;
}
.sidenav-btn[aria-current='page'] {
  background: transparent;
}
/* 滑块就位前保持普通文字色，避免选中项反白字先闪在透明底上 */
.anx-sidenav:not(.is-glide-ready) .sidenav-btn[aria-current='page'],
.anx-sidenav:not(.is-glide-ready) .sidenav-btn[aria-current='page'] :deep(svg) {
  color: var(--ink);
}
.space-picker {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 0 4px;
}
.space-reload {
  justify-content: flex-start;
  width: 100%;
  color: var(--muted-text);
}
.side-card {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 12px;
  border: 1px solid var(--border);
  border-radius: calc(var(--r) + 4px);
  background:
    radial-gradient(
      120% 130% at 0% 0%,
      color-mix(in srgb, var(--acid) 14%, transparent),
      transparent 62%
    ),
    var(--surface-2);
}
.side-user {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}
.side-avatar {
  flex: none;
  display: inline-flex;
  padding: 2px;
  border-radius: calc(var(--r) + 3px);
  background: linear-gradient(
    145deg,
    color-mix(in srgb, var(--acid) 55%, transparent),
    transparent 78%
  );
}
.side-user__meta {
  min-width: 0;
}
.side-user__name {
  font-size: 14px;
  font-weight: 600;
  line-height: 1.35;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.side-user__role {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--muted-text);
  line-height: 1.4;
  white-space: nowrap;
}
.side-user__role::before {
  content: '';
  flex: none;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--acid);
}
.side-actions {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 6px;
}
.side-action {
  width: 100%;
  min-width: 0;
}
.home-hero__body {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 24px;
  background: radial-gradient(
    circle at 100% 0,
    color-mix(in srgb, var(--acid) 13%, transparent),
    transparent 58%
  );
  border-radius: var(--r);
}
.home-hero__copy {
  min-width: 0;
}
.home-hero__logo {
  flex: none;
  margin-right: 4%;
}
.diag-status {
  text-align: right;
  white-space: nowrap;
}
@media (max-width: 680px) {
  .home-hero__body {
    padding: 20px;
  }
  .home-hero__logo {
    display: none;
  }
}
</style>
