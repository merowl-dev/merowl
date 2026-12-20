<script setup lang="ts">
import { computed, onMounted, onBeforeUnmount, ref, watch } from 'vue'
import type { Workspace, Catalog, Repository } from '@merowl/contracts'
import { request, RequestError } from './session'
import CodeBrowser from './CodeBrowser.vue'
import { parseHash } from './code-view'
import Icon from './design/vue/ui/Icon.vue'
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
const statuses = { active: '已索引', failed: '接入失败', pending: '等待索引' }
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
  <div v-else class="stack">
    <section class="panel box stack">
      <div class="row">
        <h2>已接入仓库</h2>
        <small class="count">{{ catalog?.items.length ?? '–' }}</small>
        <button class="icon end" aria-label="刷新仓库" :disabled="loading" @click="refresh">
          <Icon name="refresh" />
        </button>
      </div>
      <p v-if="error" role="alert">{{ error }}</p>
      <p v-if="!catalog && loading">正在读取工作空间…</p>
      <p v-if="catalog && !catalog.items.length">
        此空间还没有仓库。{{ connect ? '请选择已授权的只读挂载。' : '请联系工作空间管理员。' }}
      </p>
      <article v-for="r in catalog?.items" :key="r.id">
        <div class="row">
          <Icon name="folder" /><strong>{{ r.github?.fullName ?? r.mountKey }}</strong
          ><span class="badge" :class="r.status === 'active' ? 'done' : r.status">{{
            statuses[r.status]
          }}</span>
          <button v-if="connect && r.status === 'active'" class="link end" @click="selected = r.id">
            查看代码
          </button>
          <button class="link" v-if="connect && !compact" :disabled="busy" @click="remove(r)">解绑</button>
        </div>
        <p>
          {{ catalog?.projects.find((p) => p.id === r.projectId)?.name }} · {{ r.ref }} · {{ r.count }} 个文件
        </p>
        <code v-if="r.commit" :title="r.commit">{{ r.commit }}</code>
        <small v-else-if="r.failure">{{ errors[r.failure] ?? '索引失败' }} 解绑后可重新接入。</small>
        <small v-else>正在等待后台执行器，请检查 Worker 和队列状态。</small>
      </article>
    </section>
    <template v-if="!compact && connect && catalog">
      <div class="split">
        <form class="panel box stack" @submit.prevent="connectRepo">
          <h2>接入本地 Git</h2>
          <p>只索引指定提交的文件清单。未提交改动、子模块、符号链接和排除项不纳入，不会调用模型或写回。</p>
          <strong>目标项目</strong>
          <div v-if="catalog.projects.length" class="choices">
            <button
              type="button"
              v-for="p in catalog.projects"
              :key="p.id"
              :aria-pressed="projectId === p.id"
              @click="projectId = p.id"
            >
              {{ p.name }}
            </button>
          </div>
          <small v-else>请先创建一个项目。</small>
          <strong>授权挂载</strong>
          <div class="choices" v-if="available.length">
            <button
              type="button"
              v-for="key in available"
              :key="key"
              :aria-pressed="mount === key"
              @click="mount = key"
            >
              {{ key }}
            </button>
          </div>
          <small v-else-if="catalog.mounts.length">可用挂载均已接入。</small>
          <small v-else
            >尚无可用挂载。请让部署者使用下方空间 ID 配置 MEROWL_MOUNTS 和 Worker 只读目录。</small
          >
          <label
            >版本<input
              class="anx-input"
              required
              maxlength="180"
              v-model.trim="refName"
              placeholder="HEAD、分支、标签或提交号"
          /></label>
          <button class="anx-btn primary" :disabled="busy || !projectId || !mount || !refName">
            接入并索引
          </button>
        </form>
        <div class="stack">
          <form class="panel box stack" @submit.prevent="project">
            <h2>创建项目</h2>
            <label
              >项目名称<input
                maxlength="80"
                class="anx-input"
                required
                v-model.trim="name"
                placeholder="例如：商城服务"
            /></label>
            <button class="secondary" :disabled="!name || busy"><Icon name="plus" />创建项目</button>
          </form>
          <section class="panel box stack">
            <h2>空间 ID</h2>
            <code>{{ workspace.id }}</code>
          </section>
        </div>
      </div>
    </template>
  </div>
</template>
<style scoped>
article {
  padding-block: 14px;
  border-top: 1px solid var(--border);
}
article p {
  font-size: 13px;
  margin: 9px 0;
  color: var(--muted-text);
}
article .row {
  flex-wrap: wrap;
}
article strong {
  min-width: 0;
  overflow-wrap: anywhere;
}
article .badge,
article .link {
  flex: none;
}
code {
  font-size: 12px;
  overflow-wrap: anywhere;
}
[role='alert'] {
  color: var(--danger);
}
</style>
