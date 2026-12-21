<script setup lang="ts">
import { computed, ref, onMounted, onBeforeUnmount, watch } from 'vue'
import type { Catalog, GithubDashboard, GithubIssue } from '@merowl/contracts'
import { request, RequestError } from './session'
import Icon from './design/vue/ui/Icon.vue'
import TabBar from './design/vue/ui/TabBar.vue'
import SegmentedControl from './design/vue/ui/SegmentedControl.vue'
import PanelBlock from './design/vue/ui/PanelBlock.vue'
import Badge from './design/vue/ui/Badge.vue'
import AlertBox from './design/vue/ui/AlertBox.vue'
import EmptyState from './design/vue/ui/EmptyState.vue'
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
const views = { issues: '仓库与 Issue', jobs: '同步监控', setup: 'App 配置引导' }
const stateOptions = [
  { value: 'all', label: '全部' },
  { value: 'open', label: '打开' },
  { value: 'closed', label: '已关闭' },
]
function setView(value: string) {
  if (value === 'issues' || value === 'jobs' || value === 'setup') view.value = value
}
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
const jobTones: Record<string, string> = {
  pending: 'warn',
  queued: 'warn',
  running: 'warn',
  succeeded: 'ok',
  done: 'ok',
  failed: 'danger',
  cancelled: 'neutral',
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
  <div class="anx-stack-4 gh">
    <div class="tabs-row">
      <TabBar :active="view" class="gh-tabs">
        <button
          v-for="(title, k) in views"
          :key="k"
          type="button"
          role="tab"
          class="anx-tab"
          :aria-selected="view === k"
          @click="setView(k)"
        >
          {{ title }}
        </button>
      </TabBar>
      <button type="button" class="anx-btn anx-btn--ghost anx-btn--sm" @click="load">
        <Icon name="refresh" />刷新状态
      </button>
    </div>

    <AlertBox v-if="notice" tone="danger" :text="notice" />
    <p v-if="loading" role="status" class="anx-t-muted">正在读取授权范围…</p>

    <template v-if="dashboard && catalog">
      <PanelBlock v-if="view === 'setup'" title="创建与配置 GitHub App">
        <div class="anx-stack-4">
          <p class="anx-t-sm">
            1. 在 GitHub 的开发者设置中注册 GitHub App，选择测试仓库所属账号，填写应用名称和可访问的 HTTPS
            主页。
          </p>
          <div>
            <a
              href="https://github.com/settings/apps/new"
              target="_blank"
              rel="noopener noreferrer"
              class="anx-btn anx-btn--ghost anx-btn--sm"
              >打开个人账号注册页 <Icon name="external"
            /></a>
          </div>
          <p class="anx-t-sm">
            2. 复制回调与 Webhook 地址。公开部署请使用 HTTPS，GitHub 无法向本机回环地址投递。
          </p>
          <div class="anx-stack-3">
            <div class="anx-stack-2">
              <span class="anx-field__label">用户授权回调</span>
              <code class="anx-code anx-code--wrap">{{ dashboard.callback }}</code>
            </div>
            <div class="anx-stack-2">
              <span class="anx-field__label">Webhook · application/json</span>
              <code class="anx-code anx-code--wrap">{{ dashboard.callback.replace('/callback', '/webhook') }}</code>
            </div>
          </div>
          <p class="anx-t-sm">
            3. 设置最小只读权限。试点使用 Metadata、Issues，按需开启 Pull requests，订阅 Issues、Issue
            comment、Pull request。创建客户端密钥、独立 Webhook 密钥及应用私钥，在服务端配置文件路径。
          </p>
          <p class="anx-t-xs anx-t-muted">
            OAuth 配置 · {{ dashboard.app ? '已声明' : '未配置' }}　事件验签 ·
            {{ dashboard.webhook ? '已声明' : '未配置' }}　Worker 私钥在首次申请时验证
          </p>
          <p class="anx-t-sm">
            4. 安装到指定测试仓库。在「机器人管理」绑定同一仓库并完成安装授权。授权后可选择安装令牌同步。所有平台写入均关闭。
          </p>
          <div class="anx-row-2 anx-wrap">
            <a
              v-if="dashboard.installUrl"
              :href="dashboard.installUrl"
              target="_blank"
              rel="noopener noreferrer"
              class="anx-btn anx-btn--ghost anx-btn--sm"
              >安装到 GitHub <Icon name="external"
            /></a>
            <button type="button" class="anx-btn anx-btn--ghost anx-btn--sm" @click="emit('bots')">
              <Icon name="terminal" />前往机器人授权
            </button>
          </div>
        </div>
      </PanelBlock>

      <template v-else>
        <div v-if="dashboard.targets.length" class="anx-row-2 anx-wrap">
          <button
            v-for="r in dashboard.targets"
            :key="r.remoteId"
            type="button"
            class="anx-btn anx-btn--sm choice-btn"
            :class="target === r.remoteId ? 'anx-btn--primary' : 'anx-btn--ghost'"
            :aria-pressed="target === r.remoteId"
            @click="choose(r.remoteId)"
          >
            {{ r.fullName }}
          </button>
        </div>
        <div v-else class="anx-panel">
          <EmptyState
            icon="globe"
            title="尚未允许 GitHub 仓库"
            text="请部署者在 API 和 Worker 配置 MEROWL_GITHUB_REPOSITORIES，绑定本空间与公开仓库的数字 ID。"
          >
            <template #actions>
              <span class="anx-tag">{{ space }}</span>
            </template>
          </EmptyState>
        </div>

        <PanelBlock
          v-if="selected"
          :title="selected.fullName"
        >
          <template #actions>
            <Badge text="公开 · 只读" tone="neutral" />
            <span class="anx-t-xs anx-t-muted">ID {{ selected.remoteId }}</span>
          </template>
          <div class="anx-stack-4">
            <p class="anx-t-muted anx-t-sm">
              安装授权 ·
              {{ grant ? '已核验 ' + grant.installation : '未关联' }}　公开代码可通过安装授权建立索引，未配置
              App 也可手动试点。
            </p>
            <template v-if="!repo">
              <div class="anx-stack-2">
                <span class="anx-field__label">目标项目</span>
                <div class="anx-row-2 anx-wrap" v-if="catalog.projects.length">
                  <button
                    v-for="p in catalog.projects"
                    :key="p.id"
                    type="button"
                    class="anx-btn anx-btn--sm choice-btn"
                    :class="project === p.id ? 'anx-btn--primary' : 'anx-btn--ghost'"
                    :aria-pressed="project === p.id"
                    @click="project = p.id"
                  >
                    {{ p.name }}
                  </button>
                </div>
                <div v-else>
                  <button type="button" class="anx-btn anx-btn--quiet anx-btn--sm" @click="emit('repos')">
                    请先创建项目
                  </button>
                </div>
              </div>
              <div class="anx-field">
                <label class="anx-field__label" for="gh-branch">目标分支</label>
                <input id="gh-branch" v-model.trim="branch" class="anx-input" />
              </div>
              <div class="anx-form-actions">
                <button
                  type="button"
                  class="anx-btn anx-btn--primary"
                  :disabled="!project || busy || !branch"
                  @click="send(base + '/github/connect', { projectId: project, remoteId: target, ref: branch })"
                >
                  接入并读取文件清单
                </button>
              </div>
            </template>
            <template v-else>
              <div class="anx-row-2 anx-wrap">
                <strong>{{ repo.ref }} · {{ states[repo.jobStatus] }} · {{ repo.count }} 个文件</strong>
                <a
                  :href="'https://github.com/' + selected.fullName"
                  target="_blank"
                  rel="noopener noreferrer"
                  class="anx-btn anx-btn--quiet anx-btn--sm"
                  >在 GitHub 打开 <Icon name="external"
                /></a>
              </div>
              <span v-if="repo.commit" class="anx-tag endpoint-tag">{{ repo.commit }}</span>
              <AlertBox
                v-if="repo.failure"
                tone="danger"
                :text="(reasons[repo.failure] ?? repo.failure) + '。首次接入失败可在项目仓库解绑后重试。'"
              />
              <div class="anx-row-2 anx-wrap">
                <button type="button" class="anx-btn anx-btn--ghost" @click="emit('repos')">
                  进入项目仓库
                </button>
                <button
                  type="button"
                  class="anx-btn anx-btn--primary"
                  :disabled="busy || running || repo.status !== 'active'"
                  @click="send(remotePath(repo.id) + '/sync', { access: 'public' })"
                >
                  同步公开 Issue
                </button>
                <button
                  type="button"
                  class="anx-btn anx-btn--ghost"
                  :disabled="busy || running || !grant"
                  @click="send(remotePath(repo.id) + '/sync', { access: 'installation' })"
                >
                  使用安装令牌同步
                </button>
              </div>
              <details v-if="grant && repo.status === 'active'" class="disclosure">
                <summary>完整源码同步</summary>
                <div class="anx-stack-3 disclosure-body">
                  <p class="anx-t-muted anx-t-sm">
                    从 GitHub 读取 {{ repo.ref }} 的公开代码，核验元数据和 Git 对象后保存可读文本。最多 24
                    MiB，单文件 256 KiB。不会调用模型或写回平台。
                  </p>
                  <div>
                    <button
                      type="button"
                      class="anx-btn anx-btn--ghost anx-btn--sm"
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
                  </div>
                </div>
              </details>
              <p class="anx-t-xs anx-t-muted">
                在「项目仓库 → 查看代码」阅读源码或使用公开 API 增量更新。
              </p>
            </template>
          </div>
        </PanelBlock>

        <PanelBlock
          v-if="view === 'jobs'"
          title="同步监控"
          subtitle="显示空间最近 80 次任务中属于当前仓库的事件和 Issue 同步。"
        >
          <div class="anx-stack-4">
            <p v-if="!jobs.length" class="anx-t-muted">暂无任务</p>
            <article v-for="j in jobs" :key="j.id" class="anx-stack-2 item">
              <div class="anx-row-2 anx-wrap">
                <b>{{ j.event ?? 'Issue 同步' }}</b>
                <Badge :text="states[j.status] || j.status" :tone="jobTones[j.status] || 'neutral'" />
                <span class="anx-t-xs anx-t-muted anx-push">{{ new Date(j.createdAt).toLocaleString() }}</span>
              </div>
              <p class="anx-t-sm">
                {{ j.installation ? 'App 关联' : '公开访问' }} · 尝试 {{ j.attempts }} 次 ·
                {{ j.kind === 'issues' ? '同步条数' : '命中' }} {{ j.count ?? '—' }}
              </p>
              <p v-if="j.remaining !== null" class="anx-t-xs anx-t-muted">
                API 剩余额度 {{ j.remaining }}
                {{ j.expires ? '· 令牌到期 ' + new Date(j.expires).toLocaleString() : '' }}
              </p>
              <AlertBox v-if="j.failure" tone="danger" :text="reasons[j.failure] ?? j.failure" />
            </article>
          </div>
        </PanelBlock>

        <PanelBlock v-else-if="repo" :title="'Issue · ' + results.length">
          <div class="anx-stack-4">
            <div class="anx-row-2 anx-wrap">
              <p v-if="running" role="status" class="anx-t-sm">同步进行中…</p>
              <span class="anx-t-xs anx-t-muted anx-push">{{
                lastSuccess?.finishedAt
                  ? '上次成功 ' + new Date(lastSuccess.finishedAt).toLocaleString()
                  : '尚未同步'
              }}</span>
            </div>
            <AlertBox v-if="last?.failure" tone="danger" :text="reasons[last.failure] ?? last.failure" />
            <div class="anx-row-3 anx-wrap">
              <input
                v-model="filter"
                class="anx-input search-input"
                aria-label="搜索 Issue"
                placeholder="编号、标题、作者或标签"
              />
              <SegmentedControl :model-value="state" :options="stateOptions" @update:model-value="state = $event" />
            </div>
            <p v-if="!results.length" class="anx-t-muted">
              {{ lastSuccess ? '当前没有匹配的 Issue。PR 已排除。' : '同步后在这里查看打开和已关闭的 Issue。' }}
            </p>
            <div v-else class="anx-stack-2">
              <button
                v-for="item in results"
                :key="item.number"
                type="button"
                class="issue-item"
                @click="show(item)"
              >
                <span class="issue-main"
                  ><b>#{{ item.number }} · {{ item.title }}</b
                  ><small class="anx-t-xs anx-t-muted"
                    >{{ item.author }} · {{ item.labels.join(' / ') }}</small
                  ></span
                >
                <span class="anx-badge" :class="item.state === 'open' ? 'anx-badge--ok' : 'anx-badge--neutral'">{{
                  item.state === 'open' ? '打开' : '已关闭'
                }}</span>
              </button>
            </div>
            <article v-if="detail && selected" class="anx-stack-3 detail-item">
              <div>
                <button
                  type="button"
                  class="anx-btn anx-btn--quiet anx-btn--sm"
                  @click="detail = undefined"
                >
                  关闭详情
                </button>
              </div>
              <div class="anx-stack-2">
                <h3 class="anx-t-h3">#{{ detail.number }} {{ detail.title }}</h3>
                <p class="anx-t-xs anx-t-muted">
                  {{ detail.author }} · {{ new Date(detail.updatedAt).toLocaleString() }} ·
                  {{ detail.labels.join(' / ') }}
                </p>
              </div>
              <pre class="anx-code anx-code--wrap detail-body">{{ detail.body || '无正文' }}</pre>
              <div>
                <a
                  :href="'https://github.com/' + selected.fullName + '/issues/' + detail.number"
                  target="_blank"
                  rel="noopener noreferrer"
                  class="anx-btn anx-btn--ghost anx-btn--sm"
                  >查看原始 Issue <Icon name="external"
                /></a>
              </div>
            </article>
          </div>
        </PanelBlock>
      </template>
    </template>
  </div>
</template>
<style scoped>
.gh {
  overflow-wrap: anywhere;
}
.tabs-row {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}
.gh-tabs {
  flex: 1;
  min-width: 220px;
}
.search-input {
  flex: 1;
  min-width: min(200px, 100%);
  width: auto;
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
.endpoint-tag {
  align-self: flex-start;
  max-width: 100%;
  white-space: normal;
  overflow-wrap: anywhere;
}
.item {
  padding-top: 14px;
  border-top: 1px solid var(--border);
}
.disclosure > summary {
  cursor: pointer;
  font-size: 14px;
  font-weight: 600;
}
.disclosure-body {
  margin-top: 10px;
}
.issue-item {
  width: 100%;
  display: flex;
  align-items: flex-start;
  gap: 12px;
  padding: 12px 14px;
  border: 1px solid var(--border);
  border-radius: var(--r);
  background: var(--surface);
  color: var(--ink);
  text-align: left;
  cursor: pointer;
  transition:
    background-color var(--t) var(--ease),
    border-color var(--t) var(--ease);
}
.issue-item:hover {
  background: var(--paper);
  border-color: var(--hairline-hover);
}
.issue-main {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.issue-main b {
  font-size: 14px;
  font-weight: 600;
}
.detail-item {
  padding-top: 16px;
  border-top: 1px solid var(--border);
}
.detail-body {
  max-height: 360px;
  overflow: auto;
}
</style>
