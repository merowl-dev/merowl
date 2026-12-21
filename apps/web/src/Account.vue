<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import type { Diagnostic, Session, Workspace } from '@merowl/contracts'
import { request, RequestError } from './session'
import { themeState } from './design/vue/lib/theme'
import ConsoleShell from './ConsoleShell.vue'
import { closeAllOverlays } from './design/vue/overlay/manager'
import Icon from './design/vue/ui/Icon.vue'
import AlertBox from './design/vue/ui/AlertBox.vue'
import FieldInput from './design/vue/ui/FieldInput.vue'
import ToastHost from './design/vue/overlay/ToastHost.vue'
import { toast } from './design/vue/overlay/toast'
type View = 'boot' | 'login' | 'setup' | 'home' | 'unavailable'
const view = ref<View>('boot'),
  busy = ref(false),
  message = ref(''),
  account = ref<Session>(),
  spaces = ref<Workspace[]>([])
const workspace = ref<Workspace>(),
  abilities = ref<string[]>([]),
  checks = ref<Diagnostic[]>([])
const identifier = ref(''),
  email = ref(''),
  key = ref(''),
  password = ref(''),
  newPassword = ref(''),
  spaceName = ref('个人工作空间')
const dark = computed(() => themeState.value === 'dark')
const features = [
  {
    icon: 'hash',
    title: '固定提交索引',
    text: '只读取已授权的本地 Git 仓库，分析结果与固定提交一一对应，不改动工作区。',
  },
  {
    icon: 'book',
    title: '可追溯的知识',
    text: '把结论、证据与冲突放进同一条复核流程，随时回到代码上下文。',
  },
  {
    icon: 'send',
    title: '协作闭环',
    text: '连接 Issue、GitHub 与值守机器人，让重复排查沉淀为可复用的判断。',
  },
]
const text: Record<string, string> = {
  SETUP_DENIED: '初始化凭据无效，请核对部署端的凭据文件。',
  SETUP_UNAVAILABLE: '请先在部署端配置一次性凭据文件。',
  INVALID_CREDENTIALS: '账号或密码不正确。',
  REAUTH_FAILED: '请核对当前密码。',
  VALIDATION_FAILED: '请检查用户名、邮箱和密码。密码需 15–128 个字符，不能使用重复字符或常见弱口令。',
  ORIGIN_REJECTED: '当前页面地址与服务端配置不符，请核对 MEROWL_ORIGIN。',
  RATE_LIMITED: '尝试次数过多，请稍后再试。',
  DEPENDENCY_UNAVAILABLE: '请检查数据库连接和迁移状态。',
  NOT_FOUND: '没有该空间的访问权限，请刷新。',
}

function clearSession() {
  closeAllOverlays()
  account.value = undefined
  workspace.value = undefined
  spaces.value = []
  abilities.value = []
  checks.value = []
}
async function run(action: () => Promise<void>, clearInputs = true) {
  if (busy.value) return
  busy.value = true
  message.value = ''
  try {
    await action()
  } catch (err) {
    if (view.value === 'boot') view.value = 'unavailable'
    if (err instanceof RequestError) {
      if (err.code === 'SETUP_COMPLETED' || err.status === 401) {
        clearSession()
        view.value = 'login'
      }
      if (err.code === 'SETUP_REQUIRED') view.value = 'setup'
      if (err.status === 404) {
        closeAllOverlays()
        workspace.value = undefined
        abilities.value = []
        spaces.value = []
      }
      message.value =
        text[err.code] ??
        (err.status === 401
          ? '会话已失效，请重新登录。'
          : err.status === 409
            ? '状态已变化，请刷新。'
            : '请求失败，请稍后再试。')
    } else {
      message.value = '无法连接服务，请确认 API 已启动后刷新。'
    }
  } finally {
    busy.value = false
    if (clearInputs || view.value !== 'home') {
      key.value = ''
      password.value = ''
      newPassword.value = ''
    }
  }
}
async function choose(id: string) {
  const result = await request<{ workspace: Workspace; permissions: string[] }>('workspaces/' + id + '/me')
  workspace.value = result.workspace
  const url = new URL(location.href)
  url.searchParams.set('space', id)
  history.replaceState(null, '', url)
  abilities.value = result.permissions
}
async function inspect() {
  checks.value = (await request<{ checks: Diagnostic[] }>('system/diagnostics')).checks
}
async function home(session: Session) {
  account.value = session
  let cursor: string | null = null
  const found: Workspace[] = []
  do {
    const page: { items: Workspace[]; nextCursor: string | null } = await request(
      'workspaces?limit=100' + (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''),
    )
    found.push(...page.items)
    cursor = page.nextCursor
  } while (cursor)
  spaces.value = found
  const previous = new URL(location.href).searchParams.get('space')
  const selected = found.find((s) => s.id === previous) ?? found[0]
  if (selected) await choose(selected.id)
  else {
    workspace.value = undefined
    abilities.value = []
  }

  view.value = 'home'
  if (session.systemAdmin) await inspect()
}
async function boot() {
  clearSession()
  view.value = 'boot'
  if (!(await request<{ initialized: boolean }>('setup/status')).initialized) {
    view.value = 'setup'
    return
  }
  try {
    await home(await request<Session>('auth/session'))
  } catch (e) {
    if (e instanceof RequestError && e.status === 401) {
      clearSession()
      view.value = 'login'
    } else throw e
  }
}
async function submit() {
  if (view.value === 'setup') {
    await request(
      'setup',
      'POST',
      {
        login: identifier.value,
        password: password.value,
        email: email.value || undefined,
        workspaceName: spaceName.value,
      },
      key.value,
    )
    view.value = 'login'
    toast('初始化完成，请使用新账号登录')
  } else {
    const session = await request<Session>('auth/login', 'POST', {
      kind: identifier.value.includes('@') ? 'email' : 'login',
      identifier: identifier.value,
      password: password.value,
    })
    await home(session)
  }
}
async function end(path: 'logout' | 'logout-all' | 'password') {
  await request(
    'auth/' + path,
    path === 'password' ? 'PUT' : 'POST',
    path === 'logout'
      ? undefined
      : {
          currentPassword: password.value,
          ...(path === 'password' ? { newPassword: newPassword.value } : {}),
        },
  )
  clearSession()
  history.replaceState(null, '', location.pathname)
  view.value = 'login'
  toast(path === 'password' ? '密码已更改，请重新登录' : '已退出登录')
}
function checkAccess() {
  if (view.value !== 'home' || busy.value) return
  void run(async () => {
    const session = await request<Session>('auth/session')
    if (session.userId !== account.value?.userId) {
      await boot()
      return
    }
    if (workspace.value) await choose(workspace.value.id)
  }, false)
}
function shellError(err: unknown) {
  void run(async () => {
    throw err
  })
}
onMounted(() => {
  void run(boot)
  window.addEventListener('focus', checkAccess)
})
onUnmounted(() => window.removeEventListener('focus', checkAccess))
</script>
<template>
  <ConsoleShell
    v-if="view === 'home' && account"
    :account="account"
    :workspace="workspace"
    :spaces="spaces"
    :permissions="abilities"
    :checks="checks"
    :busy="busy"
    :message="message"
    @choose="(id) => run(() => choose(id))"
    @logout="run(() => end('logout'))"
    @refresh="run(inspect)"
    @reload="run(boot)"
    @error="shellError"
  >
    <template #security>
      <form class="anx-stack-4" @submit.prevent="run(() => end('password'))">
        <FieldInput
          v-model="password"
          label="当前密码"
          type="password"
          autocomplete="current-password"
          required
          placeholder="请输入当前密码"
        />
        <FieldInput
          v-model="newPassword"
          label="新密码"
          type="password"
          autocomplete="new-password"
          required
          placeholder="15–128 个字符"
          hint="密码需 15–128 个字符，不能使用重复字符或常见弱口令。"
        />
        <div class="anx-form-actions anx-wrap">
          <button class="anx-btn anx-btn--primary" :disabled="busy">
            <span v-if="busy" class="anx-btn__spinner" aria-hidden="true"></span>更改密码并重新登录
          </button>
          <button
            type="button"
            class="anx-btn anx-btn--danger-quiet"
            :disabled="!password || busy"
            @click="run(() => end('logout-all'))"
          >
            退出所有设备
          </button>
        </div>
      </form>
    </template>
  </ConsoleShell>
  <template v-else>
    <div class="auth-page">
      <main class="auth-main">
        <div class="auth-stage">
          <section class="auth-intro" aria-label="产品介绍">
            <div class="anx-stack-4">
              <img
                class="auth-logo"
                :src="dark ? '/logo-dark.svg' : '/logo.svg'"
                width="76"
                height="76"
                alt=""
              />
              <div class="anx-stack-3">
                <div>
                  <span class="anx-badge anx-badge--brand">自托管 · 代码情报</span>
                </div>
                <p class="anx-t-display auth-promo-title">让仓库里的知识，成为可复用的判断。</p>
                <p class="anx-t-muted anx-measure">
                  Merowl 在本地索引固定提交，梳理代码结构与模块关系，把可追溯的知识结论接入 Issue、GitHub 与自动化机器人。
                </p>
              </div>
              <ul class="anx-stack-3 auth-points">
                <li v-for="item in features" :key="item.title">
                  <span class="anx-appicon anx-appicon--sm" aria-hidden="true">
                    <Icon :name="item.icon" />
                  </span>
                  <div>
                    <strong>{{ item.title }}</strong>
                    <p class="anx-t-muted anx-t-sm">{{ item.text }}</p>
                  </div>
                </li>
              </ul>
            </div>
          </section>

          <section class="anx-panel auth-card">
            <div class="anx-panel__body anx-stack-4">
              <template v-if="view === 'boot' || view === 'unavailable'">
                <div class="auth-state">
                  <span class="anx-appicon anx-appicon--lg" aria-hidden="true">
                    <Icon :name="view === 'boot' ? 'activity' : 'alert-triangle'" />
                  </span>
                  <div class="anx-stack-2">
                    <h1 class="anx-t-h1">
                      {{ view === 'boot' ? '正在检查实例…' : '服务尚未就绪' }}
                    </h1>
                    <p class="anx-t-muted">需要启动 API 并完成数据库迁移。</p>
                  </div>
                  <AlertBox v-if="message" tone="danger" :text="message" />
                  <button
                    type="button"
                    class="anx-btn anx-btn--primary"
                    :disabled="busy"
                    @click="run(boot)"
                  >
                    <span v-if="busy" class="anx-btn__spinner" aria-hidden="true"></span>重新检查
                  </button>
                </div>
              </template>

              <form
                v-if="view === 'setup' || view === 'login'"
                :key="view"
                class="anx-stack-4"
                @submit.prevent="run(submit)"
              >
                <div class="anx-stack-2">
                  <div class="anx-row-2">
                    <span
                      class="anx-badge"
                      :class="view === 'setup' ? 'anx-badge--brand' : 'anx-badge--neutral'"
                      >{{ view === 'setup' ? '首次设置' : '自托管实例' }}</span
                    >
                  </div>
                  <h1 class="anx-t-h1">
                    {{ view === 'setup' ? '创建管理员账号' : '登录 Merowl' }}
                  </h1>
                  <p v-if="view === 'setup'" class="anx-t-muted">
                    完成设置后将创建个人空间。代码平台与模型可以稍后接入。
                  </p>
                  <p v-else class="anx-t-muted">使用自托管账号进入你的工作空间。</p>
                </div>

                <AlertBox v-if="message" tone="danger" :text="message" />

                <FieldInput
                  v-if="view === 'setup'"
                  :model-value="key"
                  label="一次性设置凭据"
                  type="password"
                  autocomplete="off"
                  required
                  placeholder="读取 .secrets/setup-token"
                  @update:model-value="key = $event.trim()"
                />
                <FieldInput
                  :model-value="identifier"
                  :label="view === 'setup' ? '用户名' : '用户名或邮箱'"
                  autocomplete="username"
                  required
                  :placeholder="view === 'setup' ? '3–40 位字母、数字、下划线或短横线' : '请输入账号'"
                  @update:model-value="identifier = $event.trim()"
                />
                <FieldInput
                  v-if="view === 'setup'"
                  :model-value="email"
                  label="邮箱（可选）"
                  type="email"
                  autocomplete="email"
                  placeholder="name@example.com"
                  @update:model-value="email = $event.trim()"
                />
                <FieldInput
                  v-model="password"
                  label="密码"
                  type="password"
                  required
                  :autocomplete="view === 'setup' ? 'new-password' : 'current-password'"
                  :placeholder="view === 'setup' ? '15–128 个字符' : '请输入密码'"
                  :hint="
                    view === 'setup'
                      ? '15–128 个字符，不能使用重复字符或常见弱口令。'
                      : undefined
                  "
                />
                <div v-if="view === 'setup'" class="anx-field">
                  <label class="anx-field__label" for="setup-space-name"
                    >工作空间名称<span class="anx-req" aria-hidden="true">*</span></label
                  >
                  <input
                    id="setup-space-name"
                    class="anx-input"
                    maxlength="80"
                    required
                    v-model.trim="spaceName"
                  />
                </div>

                <button type="submit" class="anx-btn anx-btn--primary anx-btn--block" :disabled="busy">
                  <span v-if="busy" class="anx-btn__spinner" aria-hidden="true"></span>
                  {{ busy ? '请稍候…' : view === 'setup' ? '完成初始化' : '登录' }}
                </button>
              </form>
            </div>
          </section>
        </div>
        <p class="anx-plain__foot auth-foot">Merowl · 自托管代码情报与知识协作</p>
      </main>
    </div>
  </template>
  <ToastHost />
</template>
<style scoped>
.auth-page {
  min-height: 100dvh;
  display: flex;
  flex-direction: column;
  background:
    radial-gradient(
      circle at 12% 16%,
      color-mix(in srgb, var(--acid) 16%, transparent),
      transparent 42%
    ),
    radial-gradient(
      circle at 88% 84%,
      color-mix(in srgb, var(--acid) 11%, transparent),
      transparent 46%
    ),
    var(--page);
}
.auth-main {
  flex: 1;
  width: 100%;
  max-width: 1120px;
  margin: 0 auto;
  padding: 44px var(--gutter) 32px;
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 32px;
}
.auth-stage {
  display: grid;
  grid-template-columns: minmax(0, 1.05fr) minmax(340px, 440px);
  gap: 56px;
  align-items: center;
}
.auth-logo {
  display: block;
  border-radius: 18px;
}
.auth-promo-title {
  max-width: 15ch;
  line-height: 1.2;
  letter-spacing: -0.035em;
}
.auth-points li {
  display: flex;
  align-items: flex-start;
  gap: 12px;
}
.auth-points strong {
  display: block;
  font-size: 14px;
  font-weight: 600;
  line-height: 1.45;
}
.auth-points p {
  margin-top: 2px;
}
.auth-card {
  background: var(--glass-bg);
  backdrop-filter: blur(var(--glass-blur)) saturate(var(--glass-saturate))
    brightness(var(--glass-brightness));
  -webkit-backdrop-filter: blur(var(--glass-blur)) saturate(var(--glass-saturate))
    brightness(var(--glass-brightness));
  border-color: var(--glass-line);
  border-radius: var(--glass-radius);
  box-shadow: var(--glass-shadow);
}
.auth-card .anx-panel__body {
  padding: 32px;
}
.auth-state {
  display: grid;
  justify-items: start;
  gap: 18px;
}
.auth-state .anx-stack-2 {
  gap: 6px;
}
.auth-foot {
  margin: 0 auto;
}
@media (max-width: 900px) {
  .auth-main {
    padding: 28px 16px 36px;
    justify-content: flex-start;
  }
  .auth-stage {
    grid-template-columns: minmax(0, 1fr);
    max-width: 480px;
    width: 100%;
    margin: 0 auto;
    gap: 24px;
  }
  .auth-intro {
    display: none;
  }
}
@media (max-width: 540px) {
  .auth-card .anx-panel__body {
    padding: 22px 18px;
  }
}
</style>
