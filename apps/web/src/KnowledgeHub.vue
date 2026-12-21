<script setup lang="ts">
import { computed, onMounted, onBeforeUnmount, ref, shallowRef } from 'vue'
import type { Catalog, CodeFile, IndexHistory, Repository, Snapshot } from '@merowl/contracts'
import { request, RequestError } from './session'
import { locationHash } from './code-view'
import Knowledge from './Knowledge.vue'
import Icon from './design/vue/ui/Icon.vue'
import SelectMenu from './design/vue/ui/SelectMenu.vue'
import Badge from './design/vue/ui/Badge.vue'
import AlertBox from './design/vue/ui/AlertBox.vue'
import EmptyState from './design/vue/ui/EmptyState.vue'
const props = defineProps<{ space: string }>()
const emit = defineEmits<{ error: [e: unknown]; open: [hash: string] }>()
const root = 'workspaces/' + props.space + '/repositories'
const repos = ref<Repository[]>([]),
  current = ref<Repository>(),
  versions = ref<IndexHistory>(),
  snapshot = ref<Snapshot>()
const files = shallowRef<CodeFile[]>([]),
  error = ref(''),
  loading = ref(true)
const api = computed(() => root + '/' + current.value?.id + '/snapshots/' + snapshot.value?.id)
const repoOptions = computed(() =>
  repos.value.map((r) => ({ value: r.id, label: r.github?.fullName ?? r.mountKey })),
)
const snapshotOptions = computed(() =>
  (versions.value?.history ?? [])
    .filter((v) => v.stats)
    .map((v) => ({
      value: v.id,
      label: `${v.ref} · ${v.commit.slice(0, 10)} · ${new Date(v.indexedAt).toLocaleString()}`,
    })),
)
let seq = 0
onBeforeUnmount(() => seq++)
function fail(e: unknown) {
  snapshot.value = undefined
  files.value = []
  if (e instanceof RequestError && [401, 403, 404].includes(e.status)) emit('error', e)
  else error.value = '知识中心暂时不可用，请刷新后重试。'
}
async function choose(repo?: Repository, version?: Snapshot) {
  versions.value = undefined
  const id = ++seq
  loading.value = true
  error.value = ''
  snapshot.value = undefined
  files.value = []
  try {
    if (!repo) {
      const catalog = await request<Catalog>(root)
      if (seq !== id) return
      repos.value = catalog.items.filter((r) => r.status === 'active')
      repo = repos.value.find((r) => r.id === current.value?.id) ?? repos.value[0]
    }
    current.value = repo
    if (!repo) return
    const path = root + '/' + repo.id + '/snapshots'
    const history = await request<IndexHistory>(path)
    if (seq !== id) return
    versions.value = history
    const target = history.history.find((v) => v.id === (version?.id ?? history.current))
    if (!target?.stats) return
    const tree = await request<{ items: CodeFile[] }>(path + '/' + target.id + '/tree')
    if (seq !== id) return
    files.value = tree.items
    snapshot.value = target
  } catch (e) {
    if (id === seq) fail(e)
  } finally {
    if (id === seq) loading.value = false
  }
}
function pickRepo(id: string) {
  const repo = repos.value.find((r) => r.id === id)
  if (repo) void choose(repo)
}
function pickSnapshot(id: string) {
  const version = versions.value?.history.find((v) => v.id === id)
  if (version && current.value) void choose(current.value, version)
}
function open(file: string, line: number) {
  if (current.value && snapshot.value)
    emit('open', locationHash(current.value.id, snapshot.value.id, file, line, line))
}
onMounted(() => choose())
</script>
<template>
  <div class="anx-stack-4 hub">
    <div class="anx-row-3 anx-wrap scope">
      <Icon name="folder" :size="18" />
      <div v-if="current" class="scope-control">
        <SelectMenu
          :model-value="current.id"
          :options="repoOptions"
          :disabled="loading"
          aria-label="选择仓库"
          placeholder="选择仓库"
          @update:model-value="pickRepo"
        />
      </div>
      <div v-if="versions && current" class="scope-control scope-control--wide">
        <SelectMenu
          :model-value="snapshot?.id || ''"
          :options="snapshotOptions"
          :disabled="loading"
          aria-label="选择快照"
          placeholder="选择快照"
          @update:model-value="pickSnapshot"
        />
      </div>
      <Badge
        v-if="snapshot"
        :text="snapshot.id === versions?.current ? '当前快照' : '历史快照'"
        :tone="snapshot.id === versions?.current ? 'ok' : 'warn'"
      />
      <button
        type="button"
        class="anx-btn anx-btn--ghost anx-btn--sm anx-push"
        :disabled="loading"
        @click="choose()"
      >
        <Icon name="refresh" />刷新仓库
      </button>
    </div>
    <p v-if="loading" role="status" class="anx-t-muted">读取已授权的仓库…</p>
    <AlertBox v-else-if="error" tone="danger" :text="error" />
    <Knowledge
      v-else-if="snapshot"
      :key="api"
      center
      :api="api"
      :files="files"
      :commit="snapshot.commit"
      :line="1"
      @open="open"
      @error="fail"
    />
    <div v-else class="anx-panel">
      <EmptyState
        icon="database"
        :title="current ? '当前仓库还没有源码索引' : '尚无可用仓库'"
        text="请先在「项目仓库」接入仓库并建立源码索引，或切换到已授权的快照。"
      />
    </div>
  </div>
</template>
<style scoped>
.scope {
  position: relative;
}
.scope-control {
  flex: 0 1 300px;
  min-width: min(220px, 100%);
  max-width: 100%;
}
.scope-control--wide {
  flex: 0 1 420px;
}
</style>
