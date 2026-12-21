<script setup lang="ts">
import { computed, onMounted, onBeforeUnmount, ref, watch } from 'vue'
import type { Workspace, Catalog, Repository } from '@merowl/contracts'
import { request, RequestError } from './session'
import CodeBrowser from './CodeBrowser.vue'
import { parseHash } from './code-view'
import Icon from './design/vue/ui/Icon.vue'
import Badge from './design/vue/ui/Badge.vue'
import AlertBox from './design/vue/ui/AlertBox.vue'
import EmptyState from './design/vue/ui/EmptyState.vue'
import { confirmDialog } from './design/vue/overlay/manager'
import { toast } from './design/vue/overlay/toast'
const props = defineProps<{ workspace: Workspace; compact: boolean; connect: boolean }>()
const emit = defineEmits<{ error: [err: unknown] }>()
const base = 'workspaces/' + props.workspace.id
const selected = ref(parseHash(location.hash)?.repo)
const active = computed(() =>
  catalog.value?.items.find((item) => item.id === selected.value && item.status === 'active'),
)
function leave() {
  selected.value = undefined
  history.replaceState(null, '', location.pathname + location.search)
}
const catalog = ref<Catalog>(),
  error = ref(''),
  busy = ref(false),
  loading = ref(false)
const name = ref(''),
  projectId = ref(''),
  mount = ref(''),
  refName = ref('HEAD')
const available = computed(
  () => catalog.value?.mounts.filter((m) => !catalog.value?.items.some((r) => r.mountKey === m)) ?? [],
)
const statuses: Record<string, string> = { active: '已索引', failed: '接入失败', pending: '等待索引' }
function statusTone(status: string) {
  return status === 'active' ? 'ok' : status === 'failed' ? 'danger' : 'warn'
}
const errors: Record<string, string> = {
  INVALID_REF: '无法解析版本，请检查分支名或仓库是否为空。',
  MOUNT_UNAVAILABLE: '挂载不存在或不是受支持的本地仓库。',
  SOURCE_DENIED: '挂载范围已变化。',
  GIT_UNAVAILABLE: 'Worker 未安装 Git。',
  INDEX_FAILED: '索引失败或超出读取上限。',
  INDEX_IN_PROGRESS: '已有索引任务正在运行。',
  MOUNT_IN_USE: '该挂载已接入，请刷新列表。',
  VALIDATION_FAILED: '请检查项目、挂载标识和版本格式。',
}
let timer: number | undefined,
  disposed = false,
  revision = 0
let requestKey = crypto.randomUUID()
watch([projectId, mount, refName], () => {
  requestKey = crypto.randomUUID()
})
function fail(e: unknown) {
  if (disposed) return
  if (e instanceof RequestError && [401, 403, 404].includes(e.status)) {
    catalog.value = undefined
    emit('error', e)
  } else
    error.value = e instanceof RequestError && errors[e.code] ? errors[e.code]! : '请求未完成，请刷新查看。'
}
async function refresh() {
  const seq = ++revision
  clearTimeout(timer)
  loading.value = true
  error.value = ''
  try {
    const result = await request<Catalog>(base + '/repositories')
    if (seq !== revision || disposed) return
    catalog.value = result
    if (!result.projects.some((p) => p.id === projectId.value)) projectId.value = result.projects[0]?.id ?? ''
    if (!available.value.includes(mount.value)) mount.value = available.value[0] ?? ''
    if (selected.value && !active.value) {
      error.value = '原仓库已解绑或不可访问。'
      leave()
    }
    if (result.items.some((r) => r.jobStatus === 'queued' || r.jobStatus === 'running'))
      timer = window.setTimeout(refresh, 2500)
  } catch (e) {
    if (seq === revision) {
      fail(e)
      if (selected.value) leave()
    }
  } finally {
    if (seq === revision) loading.value = false
  }
}
async function perform(fn: () => Promise<void>) {
  if (busy.value || disposed) return
  busy.value = true
  error.value = ''
  try {
    await fn()
    await refresh()
  } catch (e) {
    fail(e)
  } finally {
    busy.value = false
  }
}
function project() {
  const title = name.value.trim()
  if (!title) return
  return perform(async () => {
    const result = await request<{ id: string }>(base + '/projects', 'POST', { name: title })
    projectId.value = result.id
    name.value = ''
    toast('项目已创建')
  })
}
function connectRepo() {
  return perform(async () => {
    await request(
      base + '/repositories',
      'POST',
      { projectId: projectId.value, mountKey: mount.value, ref: refName.value },
      undefined,
      { 'Idempotency-Key': requestKey },
    )
    requestKey = crypto.randomUUID()
    toast('已登记接入任务')
  })
}
function remove(r: Repository) {
  confirmDialog({
    title: '解绑 ' + (r.github?.fullName ?? r.mountKey) + '？',
    desc: '清除本实例中该仓库的全部快照、正文与符号，保留本地 Git 原件。',
    tone: 'danger',
    confirmText: '确认解绑',
    onConfirm: ({ close }) => {
      close()
      void perform(async () => {
        await request(base + '/repositories/' + r.id, 'DELETE', undefined, undefined, {
          'If-Match': '"' + r.generation + '"',
        })
        toast('仓库已解绑')
      })
    },
  })
}
function verifyAccess() {
  if (active.value && !busy.value) void refresh()
}
onMounted(() => {
  window.addEventListener('focus', verifyAccess)
  void refresh()
})
onBeforeUnmount(() => {
  window.removeEventListener('focus', verifyAccess)
  disposed = true
  clearTimeout(timer)
})
</script>
<template>
  <CodeBrowser
    v-if="active && connect"
    :key="active.id"
    :repo="active"
    :base="base"
    @back="leave"
    @refresh="refresh"
    @error="fail"
  />
  <div v-else class="anx-stack-5">
    <section class="anx-panel">
      <div class="anx-panel__head">
        <div>
          <h2>已接入仓库</h2>
          <p>{{ catalog?.items.length ?? '–' }} 个仓库</p>
        </div>
        <div class="anx-panel__head-actions">
          <button
            type="button"
            class="anx-iconbtn"
            aria-label="刷新仓库"
            title="刷新仓库"
            :disabled="loading"
            @click="refresh"
          >
            <Icon name="refresh" />
          </button>
        </div>
      </div>
      <div class="anx-panel__body anx-stack-4">
        <AlertBox v-if="error" tone="danger" :text="error" />
        <p v-if="!catalog && loading" class="anx-t-muted" role="status">正在读取工作空间…</p>
        <EmptyState
          v-if="catalog && !catalog.items.length"
          icon="folder"
          title="此空间还没有仓库"
          :text="connect ? '请选择已授权的只读挂载。' : '请联系工作空间管理员。'"
        />
        <div v-if="catalog?.items.length" class="anx-stack-3">
          <article v-for="r in catalog.items" :key="r.id" class="anx-stack-2 repo-item">
            <div class="anx-row-2 anx-wrap">
              <Icon name="folder" :size="17" />
              <strong class="repo-name">{{ r.github?.fullName ?? r.mountKey }}</strong>
              <Badge :text="statuses[r.status] || r.status" :tone="statusTone(r.status)" />
              <div class="anx-push anx-row-2">
                <button
                  v-if="connect && r.status === 'active'"
                  type="button"
                  class="anx-btn anx-btn--ghost anx-btn--sm"
                  @click="selected = r.id"
                >
                  查看代码
                </button>
                <button
                  v-if="connect && !compact"
                  type="button"
                  class="anx-btn anx-btn--danger-quiet anx-btn--sm"
                  :disabled="busy"
                  @click="remove(r)"
                >
                  解绑
                </button>
              </div>
            </div>
            <p class="anx-t-sm anx-t-muted repo-meta">
              {{ catalog.projects.find((p) => p.id === r.projectId)?.name }} · {{ r.ref }} ·
              {{ r.count }} 个文件
            </p>
            <span v-if="r.commit" class="anx-tag repo-commit" :title="r.commit">{{ r.commit }}</span>
            <p v-else-if="r.failure" class="anx-t-sm repo-failure">
              {{ errors[r.failure] ?? '索引失败' }} 解绑后可重新接入。
            </p>
            <p v-else class="anx-t-sm anx-t-muted">正在等待后台执行器，请检查 Worker 和队列状态。</p>
          </article>
        </div>
      </div>
    </section>

    <template v-if="!compact && connect && catalog">
      <div class="anx-grid-2">
        <form class="anx-panel" @submit.prevent="connectRepo">
          <div class="anx-panel__head">
            <div>
              <h2>接入本地 Git</h2>
            </div>
          </div>
          <div class="anx-panel__body anx-stack-4">
            <p class="anx-t-muted anx-t-sm">
              只索引指定提交的文件清单。未提交改动、子模块、符号链接和排除项不纳入，不会调用模型或写回。
            </p>
            <div class="anx-stack-2">
              <span class="anx-field__label">目标项目</span>
              <div v-if="catalog.projects.length" class="anx-row-2 anx-wrap">
                <button
                  type="button"
                  v-for="p in catalog.projects"
                  :key="p.id"
                  class="anx-btn anx-btn--sm"
                  :class="projectId === p.id ? 'anx-btn--primary' : 'anx-btn--ghost'"
                  :aria-pressed="projectId === p.id"
                  @click="projectId = p.id"
                >
                  {{ p.name }}
                </button>
              </div>
              <p v-else class="anx-t-muted anx-t-sm">请先创建一个项目。</p>
            </div>
            <div class="anx-stack-2">
              <span class="anx-field__label">授权挂载</span>
              <div v-if="available.length" class="anx-row-2 anx-wrap">
                <button
                  type="button"
                  v-for="key in available"
                  :key="key"
                  class="anx-btn anx-btn--sm"
                  :class="mount === key ? 'anx-btn--primary' : 'anx-btn--ghost'"
                  :aria-pressed="mount === key"
                  @click="mount = key"
                >
                  {{ key }}
                </button>
              </div>
              <p v-else-if="catalog.mounts.length" class="anx-t-muted anx-t-sm">
                可用挂载均已接入。
              </p>
              <p v-else class="anx-t-muted anx-t-sm">
                尚无可用挂载。请让部署者使用下方空间 ID 配置 MEROWL_MOUNTS 和 Worker 只读目录。
              </p>
            </div>
            <div class="anx-field">
              <label class="anx-field__label" for="repo-ref">版本</label>
              <input
                id="repo-ref"
                class="anx-input"
                required
                maxlength="180"
                v-model.trim="refName"
                placeholder="HEAD、分支、标签或提交号"
              />
            </div>
            <div class="anx-form-actions">
              <button
                type="submit"
                class="anx-btn anx-btn--primary"
                :disabled="busy || !projectId || !mount || !refName"
              >
                接入并索引
              </button>
            </div>
          </div>
        </form>

        <div class="anx-stack-4">
          <form class="anx-panel" @submit.prevent="project">
            <div class="anx-panel__head">
              <div>
                <h2>创建项目</h2>
              </div>
            </div>
            <div class="anx-panel__body anx-stack-4">
              <div class="anx-field">
                <label class="anx-field__label" for="project-name">项目名称</label>
                <input
                  id="project-name"
                  maxlength="80"
                  class="anx-input"
                  required
                  v-model.trim="name"
                  placeholder="例如：商城服务"
                />
              </div>
              <div class="anx-form-actions">
                <button type="submit" class="anx-btn anx-btn--ghost" :disabled="!name || busy">
                  <Icon name="plus" />创建项目
                </button>
              </div>
            </div>
          </form>
          <section class="anx-panel">
            <div class="anx-panel__head">
              <div>
                <h2>空间 ID</h2>
              </div>
            </div>
            <div class="anx-panel__body">
              <span class="anx-tag repo-commit">{{ workspace.id }}</span>
            </div>
          </section>
        </div>
      </div>
    </template>
  </div>
</template>
<style scoped>
.repo-item {
  padding-top: 14px;
  border-top: 1px solid var(--border);
}
.repo-item:first-child {
  padding-top: 0;
  border-top: 0;
}
.repo-name {
  min-width: 0;
  overflow-wrap: anywhere;
}
.repo-commit {
  align-self: flex-start;
  max-width: 100%;
  white-space: normal;
  overflow-wrap: anywhere;
}
.repo-failure {
  color: var(--danger);
}
</style>
