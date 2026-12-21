<script setup lang="ts">
import { computed, ref, onMounted, onBeforeUnmount, watch } from 'vue'
import type { Catalog, GithubDashboard, GithubIssue } from '@merowl/contracts'
import { request, RequestError } from './session'
const props = defineProps<{ space: string }>()
const emit = defineEmits<{ error: [e: unknown]; bots: []; repos: [] }>()
const base = 'workspaces/' + props.space
const dashboard = ref<GithubDashboard>(),
  catalog = ref<Catalog>(),
  target = ref(''),
  project = ref(''),
  branch = ref('main'),
  busy = ref(false),
  notice = ref(''),
  loading = ref(true)
const issues = ref<GithubIssue[]>([]),
  detail = ref<GithubIssue>(),
  filter = ref(''),
  state = ref('all'),
  view = ref<'issues' | 'jobs' | 'setup'>('issues')
const selected = computed(() => dashboard.value?.targets.find((r) => r.remoteId === target.value))
const repo = computed(() => catalog.value?.items.find((r) => r.github?.remoteId === target.value))
const grant = computed(() =>
  dashboard.value?.grants.find((g) => g.repoId === repo.value?.id && g.remoteId === target.value),
)
const jobs = computed(() => dashboard.value?.jobs.filter((j) => j.repoId === repo.value?.id) ?? [])
const last = computed(() => jobs.value.find((j) => j.kind === 'issues'))
const lastSuccess = computed(() => jobs.value.find((j) => j.kind === 'issues' && j.status === 'done'))
const running = computed(() => ['running', 'queued'].includes(last.value?.status ?? ''))
const results = computed(() =>
  issues.value.filter(
    (x) =>
      (state.value === 'all' || state.value === x.state) &&
      [x.number, x.title, x.author, ...x.labels].join(' ').toLowerCase().includes(filter.value.toLowerCase()),
  ),
)
const states: Record<string, string> = {
  pending: '等待接入',
  queued: '排队中',
  running: '同步中',
  succeeded: '成功',
  done: '成功',
  failed: '失败',
  cancelled: '已取消',
}
const reasons: Record<string, string> = {
  SYNC_IN_PROGRESS: '已存在同步任务',
  GRANT_REQUIRED: '请先核验同一远端仓库的安装和管理员权限',
  GITHUB_DENIED: '无法读取 GitHub 资源，请核对名称、分支及权限',
  GITHUB_UNAVAILABLE: 'GitHub 暂时不可用',
  RATE_LIMIT: 'GitHub 额度用尽，请稍后重新同步',
  TOKEN_DENIED: '安装令牌请求失败，请检查应用权限',
  TOKEN_SCOPE: '令牌范围不匹配',
  APP_CONFIG: 'Worker 未配置应用身份或私钥',
  APP_KEY: '无法使用 GitHub App 私钥',
  SOURCE_DENIED: '来源身份不匹配、非公开或授权已失效',
  TREE_LIMIT: '文件清单被截断',
  ISSUE_LIMIT: '超过单次同步页数，本次未覆盖旧数据',
}
const remotePath = (id: string) => base + '/repositories/' + id + '/github/issues'
let timer: number | undefined,
  disposed = false,
  epoch = 0
function failure(e: unknown) {
  if (e instanceof RequestError && [401, 403, 404].includes(e.status) && e.code !== 'GRANT_REQUIRED') {
    dashboard.value = undefined
    catalog.value = undefined
    issues.value = []
    detail.value = undefined
    emit('error', e)
  } else notice.value = e instanceof RequestError ? (reasons[e.code] ?? e.code) : '暂时无法获取同步状态'
}
async function load() {
  if (disposed) return
  const n = ++epoch
  clearTimeout(timer)
  try {
    const [d, c] = await Promise.all([
      request<GithubDashboard>(base + '/github'),
      request<Catalog>(base + '/repositories'),
    ])
    if (disposed || n !== epoch) return
    dashboard.value = d
    catalog.value = c
    if (!d.targets.some((r) => r.remoteId === target.value)) target.value = d.targets[0]?.remoteId ?? ''
    if (!project.value) project.value = c.projects[0]?.id ?? ''
    const id = repo.value?.id
    if (repo.value?.status === 'active' && id) {
      const next = await request<{ items: GithubIssue[] }>(remotePath(id))
      if (!disposed && n === epoch && id === repo.value?.id) {
        issues.value = next.items
        if (
          !issues.value.some(
            (x) => x.number === detail.value?.number && x.updatedAt === detail.value.updatedAt,
          )
        )
          detail.value = undefined
      }
    } else issues.value = []
  } catch (e) {
    if (n === epoch) failure(e)
  } finally {
    if (n === epoch && !disposed) {
      loading.value = false
      timer = window.setTimeout(
        load,
        running.value || ['running', 'queued'].includes(repo.value?.jobStatus ?? '') ? 2300 : 16000,
      )
    }
  }
}
watch(target, () => {
  detail.value = undefined
  issues.value = []
  filter.value = ''
  notice.value = ''
  branch.value = 'main'
})
async function send(path: string, body: object) {
  if (busy.value) return
  busy.value = true
  notice.value = ''
  try {
    await request(path, 'POST', body, undefined, { 'Idempotency-Key': crypto.randomUUID() })
    await load()
  } catch (e) {
    failure(e)
  } finally {
    busy.value = false
  }
}
async function show(item: GithubIssue) {
  const id = repo.value?.id
  if (!id) return
  try {
    const r = await request<GithubIssue>(remotePath(id) + '/' + item.number)
    if (id === repo.value?.id) detail.value = r
  } catch (e) {
    failure(e)
  }
}
function choose(id: string) {
  target.value = id
  void load()
}
onMounted(() => load())
onBeforeUnmount(() => {
  disposed = true
  clearTimeout(timer)
})
</script>
<template>
  <div class="stack gh">
    <div class="row">
      <button
        v-for="(title, k) in { issues: '仓库与 Issue', jobs: '同步监控', setup: 'App 配置引导' }"
        :key="k"
        class="secondary"
        :aria-pressed="view === k"
        @click="view = k"
      >
        {{ title }}</button
      ><button class="link end" @click="load">刷新状态</button>
    </div>
    <p role="alert" v-if="notice">{{ notice }}</p>
    <p v-if="loading">正在读取授权范围…</p>
    <template v-if="dashboard && catalog">
      <section v-if="view === 'setup'" class="panel box stack">
        <h2>创建与配置 GitHub App</h2>
        <p>
          1. 在 GitHub 的开发者设置中注册 GitHub App，选择测试仓库所属账号，填写应用名称和可访问的 HTTPS
          主页。
        </p>
        <a href="https://github.com/settings/apps/new" target="_blank" rel="noopener noreferrer"
          >打开个人账号注册页 ↗</a
        >
        <p>2. 复制回调与 Webhook 地址。公开部署请使用 HTTPS，GitHub 无法向本机回环地址投递。</p>
        <small>用户授权回调</small><code>{{ dashboard.callback }}</code
        ><small>Webhook · application/json</small
        ><code>{{ dashboard.callback.replace('/callback', '/webhook') }}</code>
        <p>
          3. 设置最小只读权限。试点使用 Metadata、Issues，按需开启 Pull requests，订阅 Issues、Issue
          comment、Pull request。创建客户端密钥、独立 Webhook 密钥及应用私钥，在服务端配置文件路径。
        </p>
        <small
          >OAuth 配置 · {{ dashboard.app ? '已声明' : '未配置' }}　事件验签 ·
          {{ dashboard.webhook ? '已声明' : '未配置' }}　Worker 私钥在首次申请时验证</small
        >
        <p>
          4.
          安装到指定测试仓库。在「机器人管理」绑定同一仓库并完成安装授权。授权后可选择安装令牌同步。所有平台写入均关闭。
        </p>
        <a v-if="dashboard.installUrl" :href="dashboard.installUrl" target="_blank" rel="noopener noreferrer"
          >安装到 GitHub ↗</a
        >
        <button class="secondary" @click="emit('bots')">前往机器人授权</button>
      </section>
      <template v-else>
        <div v-if="dashboard.targets.length" class="row">
          <button
            v-for="r in dashboard.targets"
            :key="r.remoteId"
            class="secondary"
            :aria-pressed="target === r.remoteId"
            @click="choose(r.remoteId)"
          >
            {{ r.fullName }}
          </button>
        </div>
        <div v-else class="panel box stack">
          <b>尚未允许 GitHub 仓库</b>
          <p>请部署者在 API 和 Worker 配置 MEROWL_GITHUB_REPOSITORIES，绑定本空间与公开仓库的数字 ID。</p>
          <code>{{ space }}</code>
        </div>
        <section v-if="selected" class="panel box stack">
          <div class="row">
            <h2>{{ selected.fullName }}</h2>
            <span class="badge">公开 · 只读</span><small class="end">ID {{ selected.remoteId }}</small>
          </div>
          <small
            >安装授权 ·
            {{ grant ? '已核验 ' + grant.installation : '未关联' }}　公开代码可通过安装授权建立索引，未配置
            App 也可手动试点。</small
          >
          <template v-if="!repo">
            <div class="row">
              <button
                v-for="p in catalog.projects"
                :key="p.id"
                class="secondary"
                :aria-pressed="project === p.id"
                @click="project = p.id"
              >
                {{ p.name }}
              </button>
            </div>
            <button v-if="!catalog.projects.length" class="link" @click="emit('repos')">请先创建项目</button>
            <label>目标分支<input v-model.trim="branch" class="anx-input" /></label>
            <button
              class="anx-btn primary"
              :disabled="!project || busy || !branch"
              @click="send(base + '/github/connect', { projectId: project, remoteId: target, ref: branch })"
            >
              接入并读取文件清单
            </button>
          </template>
          <template v-else>
            <div class="row">
              <b>{{ repo.ref }} · {{ states[repo.jobStatus] }} · {{ repo.count }} 个文件</b
              ><a :href="'https://github.com/' + selected.fullName" target="_blank" rel="noopener noreferrer"
                >在 GitHub 打开 ↗</a
              >
            </div>
            <code v-if="repo.commit">{{ repo.commit }}</code>
            <p v-if="repo.failure" role="alert">
              {{ reasons[repo.failure] ?? repo.failure }}。首次接入失败可在项目仓库解绑后重试。
            </p>
            <div class="row">
              <button class="secondary" @click="emit('repos')">进入项目仓库</button>
              <button
                class="anx-btn primary"
                :disabled="busy || running || repo.status !== 'active'"
                @click="send(remotePath(repo.id) + '/sync', { access: 'public' })"
              >
                同步公开 Issue
              </button>
              <button
                class="secondary"
                :disabled="busy || running || !grant"
                @click="send(remotePath(repo.id) + '/sync', { access: 'installation' })"
              >
                使用安装令牌同步
              </button>
            </div>
            <details v-if="grant && repo.status === 'active'">
              <summary>完整源码同步</summary>
              <p>
                从 GitHub 读取 {{ repo.ref }} 的公开代码，核验元数据和 Git 对象后保存可读文本。最多 24
                MiB，单文件 256 KiB。不会调用模型或写回平台。
              </p>
              <button
                class="secondary"
                :disabled="busy || ['running', 'queued'].includes(repo.jobStatus)"
                @click="
                  send(base + '/repositories/' + repo.id + '/indexes', {
                    ref: repo.ref,
                    includeSource: true,
                    installation: true,
                  })
                "
              >
                确认使用安装令牌建立索引
              </button>
            </details>
            <small>在「项目仓库 → 查看代码」阅读源码或使用公开 API 增量更新。</small>
          </template>
        </section>
        <section class="panel box stack" v-if="view === 'jobs'">
          <h2>同步监控</h2>
          <small>显示空间最近 80 次任务中属于当前仓库的事件和 Issue 同步。</small>
          <p v-if="!jobs.length">暂无任务</p>
          <article v-for="j in jobs" :key="j.id">
            <div class="row">
              <b>{{ j.event ?? 'Issue 同步' }} · {{ states[j.status] }}</b
              ><small class="end">{{ new Date(j.createdAt).toLocaleString() }}</small>
            </div>
            <p>
              {{ j.installation ? 'App 关联' : '公开访问' }} · 尝试 {{ j.attempts }} 次 ·
              {{ j.kind === 'issues' ? '同步条数' : '命中' }} {{ j.count ?? '—' }}
            </p>
            <small v-if="j.remaining !== null"
              >API 剩余额度 {{ j.remaining }}
              {{ j.expires ? '· 令牌到期 ' + new Date(j.expires).toLocaleString() : '' }}</small
            >
            <p v-if="j.failure" role="alert">{{ reasons[j.failure] ?? j.failure }}</p>
          </article>
        </section>
        <section class="panel box stack" v-else-if="repo">
          <div class="row">
            <h2>Issue · {{ results.length }}</h2>
            <small class="end">{{
              lastSuccess?.finishedAt
                ? '上次成功 ' + new Date(lastSuccess.finishedAt).toLocaleString()
                : '尚未同步'
            }}</small>
          </div>
          <p v-if="running">同步进行中…</p>
          <p role="alert" v-if="last?.failure">{{ reasons[last.failure] ?? last.failure }}</p>
          <div class="row">
            <input
              v-model="filter"
              class="anx-input"
              aria-label="搜索 Issue"
              placeholder="编号、标题、作者或标签"
            /><button
              v-for="(title, k) in { all: '全部', open: '打开', closed: '已关闭' }"
              class="secondary"
              :key="k"
              :aria-pressed="state === k"
              @click="state = k"
            >
              {{ title }}
            </button>
          </div>
          <p v-if="!results.length">
            {{ lastSuccess ? '当前没有匹配的 Issue。PR 已排除。' : '同步后在这里查看打开和已关闭的 Issue。' }}
          </p>
          <button class="option" v-for="item in results" :key="item.number" @click="show(item)">
            #{{ item.number }} · {{ item.title }} · {{ item.state === 'open' ? '打开' : '已关闭' }}
          </button>
          <article v-if="detail && selected">
            <button class="link" @click="detail = undefined">关闭详情</button>
            <h3>#{{ detail.number }} {{ detail.title }}</h3>
            <small
              >{{ detail.author }} · {{ new Date(detail.updatedAt).toLocaleString() }} ·
              {{ detail.labels.join(' / ') }}</small
            >
            <pre>{{ detail.body || '无正文' }}</pre>
            <a
              :href="'https://github.com/' + selected.fullName + '/issues/' + detail.number"
              target="_blank"
              rel="noopener noreferrer"
              >查看原始 Issue ↗</a
            >
          </article>
        </section>
      </template>
    </template>
  </div>
</template>
<style scoped>
.gh {
  overflow-wrap: anywhere;
}
.row {
  flex-wrap: wrap;
}
button[aria-pressed='true'],
a {
  color: var(--purple-text);
  border-color: currentColor;
}
p {
  margin: 4px 0;
}
pre,
code,
button {
  max-width: 100%;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
article {
  border-top: 1px solid var(--border);
  padding-top: 12px;
}
input {
  min-width: 0;
}
</style>
