<script setup lang="ts">
import { sourceOffer } from './source-offer'
import { computed, onMounted, onUnmounted, ref } from 'vue'
import type { Diagnostic, Session, Workspace } from '@merowl/contracts'
import { request, RequestError } from './session'
import { themeState, toggleTheme } from './design/vue/lib/theme'
import ConsoleShell from './ConsoleShell.vue'
import { closeAllOverlays } from './design/vue/overlay/manager'
import Icon from './design/vue/ui/Icon.vue'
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
const sourceUrl = sourceOffer(import.meta.env.VITE_MEROWL_SOURCE_URL)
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
      <form @submit.prevent="run(() => end('password'))">
        <h2>账号安全</h2>
        <label
          >当前密码<input
            required
            type="password"
            autocomplete="current-password"
            class="anx-input"
            v-model="password"
        /></label>
        <label
          >新密码<input
            required
            type="password"
            autocomplete="new-password"
            class="anx-input"
            v-model="newPassword"
            placeholder="15–128 个字符"
        /></label>
        <button class="anx-btn primary" :disabled="busy">更改密码并重新登录</button>
        <button
          type="button"
          class="anx-btn"
          :disabled="!password || busy"
          @click="run(() => end('logout-all'))"
        >
          退出所有设备
        </button>
      </form>
    </template>
  </ConsoleShell>
  <template v-else>
    <header>
      <strong
        ><img :src="dark ? '/logo-dark.svg' : '/logo.svg'" width="38" height="38" alt="" />Merowl</strong
      >
      <a v-if="sourceUrl" :href="sourceUrl" target="_blank" rel="noopener noreferrer">获取源码</a>
      <a href="/?health">运行检查</a>
      <button
        class="anx-iconbtn"
        aria-label="切换主题"
        @click="toggleTheme({ origin: $event.currentTarget })"
      >
        <Icon :name="dark ? 'sun' : 'moon'" />
      </button>
    </header>
    <main>
      <section v-if="view === 'boot' || view === 'unavailable'">
        <h1>{{ view === 'boot' ? '正在检查实例…' : '服务尚未就绪' }}</h1>
        <p>需要启动 API 并完成数据库迁移。</p>
        <button class="anx-btn primary" :disabled="busy" @click="run(boot)">重新检查</button>
      </section>
      <form v-if="view === 'setup' || view === 'login'" :key="view" @submit.prevent="run(submit)">
        <span class="tag">{{ view === 'setup' ? '首次设置' : '自托管实例' }}</span>
        <h1>{{ view === 'setup' ? '创建管理员账号' : '登录 Merowl' }}</h1>
        <p v-if="view === 'setup'">完成设置后将创建个人空间。代码平台与模型可以稍后接入。</p>
        <label v-if="view === 'setup'"
          >一次性设置凭据<input
            class="anx-input"
            required
            type="password"
            autocomplete="off"
            v-model.trim="key"
            placeholder="读取 .secrets/setup-token"
        /></label>
        <label
          >{{ view === 'setup' ? '用户名' : '用户名或邮箱'
          }}<input
            required
            class="anx-input"
            v-model.trim="identifier"
            autocomplete="username"
            :placeholder="view === 'setup' ? '3–40 位字母、数字、下划线或短横线' : '请输入账号'"
        /></label>
        <label v-if="view === 'setup'"
          >邮箱（可选）<input type="email" class="anx-input" v-model.trim="email" autocomplete="email"
        /></label>
        <label
          >密码<input
            required
            class="anx-input"
            v-model="password"
            type="password"
            :autocomplete="view === 'setup' ? 'new-password' : 'current-password'"
            :placeholder="view === 'setup' ? '15–128 个字符' : '请输入密码'"
        /></label>
        <label v-if="view === 'setup'"
          >工作空间名称<input class="anx-input" maxlength="80" required v-model.trim="spaceName"
        /></label>
        <button class="anx-btn primary" :disabled="busy">
          {{ busy ? '请稍候…' : view === 'setup' ? '完成初始化' : '登录' }}
        </button>
      </form>
      <p v-if="message" role="alert">{{ message }}</p>
    </main>
  </template>
  <ToastHost />
</template>
<style scoped>
header,
header strong,
section div {
  display: flex;
  align-items: center;
  gap: 10px;
}
header {
  flex-wrap: wrap;
  border-bottom: 1px solid var(--border);
  background: var(--surface);
  padding: 12px 5%;
  font-size: 14px;
}
header strong {
  margin-right: auto;
  font-size: 22px;
  letter-spacing: -0.7px;
}
header a,
.tag {
  color: var(--acid);
}
main {
  max-width: 480px;
  margin: 6vh auto;
  padding: 16px;
}
form,
section {
  border: 1px solid var(--border);
  background: var(--surface);
  padding: 28px;
  border-radius: 14px;
  display: flex;
  flex-direction: column;
  gap: 16px;
  overflow-wrap: anywhere;
}
section div {
  justify-content: space-between;
}
h1,
h2,
p {
  margin: 0;
}
h1 {
  font-size: 24px;
}
h2 {
  font-size: 18px;
}
.tag,
label {
  font-size: 14px;
  font-weight: 600;
}
input {
  margin-top: 7px;
  font-size: 15px;
}
button.primary {
  background: var(--acid);
  color: var(--on-acid);
}
p {
  color: var(--muted-text);
  font-size: 14px;
  line-height: 1.7;
}
[role='alert'] {
  color: var(--danger);
  padding: 14px;
  grid-column: 1/-1;
}
@media (max-width: 680px) {
  main {
    margin: 12px auto;
  }
  form,
  section {
    padding: 20px;
  }
}
</style>
