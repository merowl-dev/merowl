<script setup lang="ts">
import { computed, onMounted, onBeforeUnmount, ref, shallowRef } from 'vue'
import type { Catalog, CodeFile, IndexHistory, Repository, Snapshot } from '@merowl/contracts'
import { request, RequestError } from './session'
import { locationHash } from './code-view'
import Knowledge from './Knowledge.vue'
import Icon from './design/vue/ui/Icon.vue'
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
const repoMenu = ref<HTMLDetailsElement>(),
  snapshotMenu = ref<HTMLDetailsElement>()
function exclusive(active?: HTMLDetailsElement, other?: HTMLDetailsElement) {
  if (active?.open && other) other.open = false
}
function closeMenus() {
  if (repoMenu.value) repoMenu.value.open = false
  if (snapshotMenu.value) snapshotMenu.value.open = false
}
let seq = 0
onBeforeUnmount(() => seq++)
function fail(e: unknown) {
  snapshot.value = undefined
  files.value = []
  if (e instanceof RequestError && [401, 403, 404].includes(e.status)) emit('error', e)
  else error.value = '知识中心暂时不可用，请刷新后重试。'
}
async function choose(repo?: Repository, version?: Snapshot) {
  closeMenus()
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
function open(file: string, line: number) {
  if (current.value && snapshot.value)
    emit('open', locationHash(current.value.id, snapshot.value.id, file, line, line))
}
onMounted(() => choose())
</script>
<template>
  <div class="stack hub">
    <div class="row scope" @keydown.esc="closeMenus">
      <Icon name="folder" />
      <details ref="repoMenu" @toggle="exclusive(repoMenu, snapshotMenu)" v-if="current" :key="current.id">
        <summary>{{ current.github?.fullName ?? current.mountKey }} ▾</summary>
        <div class="stack panel box picker">
          <button
            class="option"
            v-for="repo in repos"
            :key="repo.id"
            :aria-pressed="repo.id === current.id"
            :disabled="loading"
            @click="choose(repo)"
          >
            {{ repo.github?.fullName ?? repo.mountKey }}
          </button>
        </div>
      </details>
      <details
        ref="snapshotMenu"
        @toggle="exclusive(snapshotMenu, repoMenu)"
        v-if="versions && current"
        :key="snapshot?.id"
      >
        <summary>{{ snapshot?.ref ?? '选择快照' }} · {{ snapshot?.commit.slice(0, 10) }} ▾</summary>
        <div class="stack panel box picker">
          <button
            class="option"
            v-for="v in versions.history"
            :key="v.id"
            :disabled="loading || !v.stats"
            @click="choose(current, v)"
          >
            {{ v.ref }} · {{ v.commit.slice(0, 10) }} · {{ new Date(v.indexedAt).toLocaleString()
            }}{{ v.stats ? '' : ' · 仅清单' }}
          </button>
        </div>
      </details>
      <small v-if="snapshot">{{ snapshot.id === versions?.current ? '当前快照' : '历史快照' }}</small>
      <button class="link end" :disabled="loading" @click="choose()">刷新仓库</button>
    </div>
    <p v-if="loading" role="status">读取已授权的仓库…</p>
    <p v-else-if="error" role="alert">{{ error }}</p>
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
    <div v-else class="panel box stack">
      <h2>{{ current ? '当前仓库还没有源码索引' : '尚无可用仓库' }}</h2>
      <p>请先在「项目仓库」接入仓库并建立源码索引，或切换到已授权的快照。</p>
    </div>
  </div>
</template>
<style scoped>
.scope {
  flex-wrap: wrap;
  position: relative;
}
summary {
  list-style: none;
  cursor: pointer;
  color: var(--purple-text);
  font-weight: 600;
  overflow-wrap: anywhere;
}
.picker {
  position: absolute;
  z-index: 5;
  max-height: 300px;
  overflow: auto;
  max-width: 100%;
  min-width: min(260px, 100%);
  left: 0;
  margin-top: 10px;
  box-shadow: var(--shadow-pop);
}
details {
  max-width: 100%;
}
</style>
