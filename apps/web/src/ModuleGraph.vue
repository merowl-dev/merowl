<script setup lang="ts">
import { computed, onMounted, ref, shallowRef } from 'vue'
import type { ModuleMap, Location, CodeFile } from '@merowl/contracts'
import { request } from './session'
import Icon from './design/vue/ui/Icon.vue'
import PanelBlock from './design/vue/ui/PanelBlock.vue'
import EmptyState from './design/vue/ui/EmptyState.vue'
import SegmentedControl from './design/vue/ui/SegmentedControl.vue'
const props = defineProps<{ api: string; files: CodeFile[]; current?: string }>()
const emit = defineEmits<{ open: [file: string, line: number]; error: [e: unknown] }>()
const graph = shallowRef<ModuleMap | null>()
const selected = ref(''),
  mode = ref<'dependency' | 'call'>('dependency'),
  filter = ref(''),
  page = ref(0)
const labels = {
  path: '路径匹配',
  local: '同文件候选',
  import: '导入候选',
  name: '同名候选',
  unknown: '未解析',
  ambiguous: '多义',
}
const modeOptions = [
  { value: 'dependency', label: '导入依赖' },
  { value: 'call', label: '函数调用' },
]
const summary = computed(() =>
  graph.value
    ? `${graph.value.modules.length} 个目录 · ${graph.value.edges.length} 条关系${graph.value.truncated ? '（已截断）' : ''}`
    : '',
)
const directory = (path: string) => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '.')
const groupName = (path: string) => (path === '.' ? '根目录' : path)
const filtered = computed(
  () => graph.value?.modules.filter((m) => m.path.toLowerCase().includes(filter.value.toLowerCase())) ?? [],
)
const related = computed(
  () =>
    graph.value?.edges.filter(
      (e) =>
        e.kind === mode.value &&
        (directory(e.source.path) === selected.value ||
          (e.target && directory(e.target.path) === selected.value)),
    ) ?? [],
)
const shown = computed(() => related.value.slice(page.value * 6, page.value * 6 + 6))
const targets = computed(() => new Map(props.files.map((f) => [f.path, f.fileId])))
function jump(position: Location) {
  const id = targets.value.get(position.path)
  if (id) emit('open', id, position.line)
}
function pick(path: string) {
  selected.value = path
  page.value = 0
}
function switchMode(value: string) {
  if (value !== 'dependency' && value !== 'call') return
  mode.value = value
  page.value = 0
}
onMounted(async () => {
  try {
    graph.value = (await request<{ graph: ModuleMap | null }>(props.api + '/graph')).graph
    const current = props.current ? directory(props.current) : undefined
    const first = graph.value?.edges.find((e) => e.target) ?? graph.value?.edges[0]
    pick(
      current && graph.value?.modules.some((m) => m.path === current)
        ? current
        : first
          ? directory(first.source.path)
          : (graph.value?.modules[0]?.path ?? ''),
    )
    if (!related.value.length) mode.value = 'call'
  } catch (e) {
    emit('error', e)
  }
})
</script>
<template>
  <PanelBlock title="模块地图" :subtitle="summary">
    <template #actions>
      <SegmentedControl :model-value="mode" :options="modeOptions" @update:model-value="switchMode" />
    </template>
    <div class="anx-stack-4">
      <p v-if="graph === undefined" class="anx-t-muted" role="status">正在读取快照…</p>
      <EmptyState
        v-else-if="!graph"
        icon="layers"
        title="这个快照没有关系数据"
        text="请先建立或更新源码索引。"
      />
      <div v-else class="graph">
        <aside class="anx-stack-2">
          <input class="anx-input" placeholder="过滤模块" aria-label="过滤模块" v-model="filter" />
          <div class="anx-stack-2 module-list">
            <button
              v-for="m in filtered.slice(0, 150)"
              :key="m.path"
              type="button"
              class="module-item"
              :aria-pressed="selected === m.path"
              @click="pick(m.path)"
            >
              <span class="module-name"><Icon name="folder" :size="16" />{{ groupName(m.path) }}</span>
              <small>{{ m.files }} 文件 · {{ m.definitions }} 定义</small>
            </button>
          </div>
          <p v-if="filtered.length > 150" class="anx-t-muted anx-t-xs">
            仅显示前 150 项，请缩小过滤范围。
          </p>
        </aside>
        <div class="anx-stack-3 map">
          <div class="anx-row-2 anx-wrap">
            <strong class="anx-t-strong">{{ groupName(selected) }} · {{ related.length }} 条</strong>
            <span class="anx-t-xs anx-t-muted">来源 → 目标，点击节点回查源码</span>
          </div>
          <p v-if="!related.length" class="anx-t-muted">当前模块未提取到此类关系。</p>
          <div v-for="(edge, i) in shown" :key="i" class="edge">
            <button type="button" class="anx-panel edge-card" @click="jump(edge.source)">
              <strong>{{ edge.source.name }}</strong
              ><small>{{ edge.source.path }} : {{ edge.source.line }}</small>
            </button>
            <div class="arrow">
              <small>{{ labels[edge.reason] }}</small
              ><svg width="100%" height="12" viewBox="0 0 90 12" preserveAspectRatio="none" aria-hidden="true">
                <path
                  d="M0 6H88L82 1M88 6L82 11"
                  stroke="currentColor"
                  :stroke-dasharray="edge.kind === 'call' ? '4 2' : 'none'"
                  fill="none"
                />
              </svg>
            </div>
            <button v-if="edge.target" type="button" class="anx-panel edge-card" @click="jump(edge.target)">
              <strong>{{ edge.label }}</strong
              ><small>{{ edge.target.path }} : {{ edge.target.line }}</small>
            </button>
            <span v-else class="anx-panel edge-card edge-missing"
              >{{ edge.label }}<small>缺少唯一可回查的定义</small></span
            >
          </div>
          <div class="anx-row-2 anx-wrap">
            <span class="anx-t-xs anx-t-muted">虚线表示调用候选。动态分派与重载需人工核实。</span>
            <div class="anx-push anx-row-2">
              <button
                v-if="page"
                type="button"
                class="anx-btn anx-btn--ghost anx-btn--sm"
                @click="page--"
              >
                上一页
              </button>
              <button
                v-if="(page + 1) * 6 < related.length"
                type="button"
                class="anx-btn anx-btn--ghost anx-btn--sm"
                @click="page++"
              >
                下一页
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  </PanelBlock>
</template>
<style scoped>
.graph {
  display: grid;
  grid-template-columns: 232px minmax(0, 1fr);
  gap: 20px;
}
aside {
  min-width: 0;
}
.module-list {
  overflow: auto;
  max-height: 540px;
}
.module-item {
  width: 100%;
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 10px 12px;
  border: 1px solid transparent;
  border-radius: var(--r);
  background: transparent;
  color: var(--ink);
  text-align: left;
  cursor: pointer;
  overflow-wrap: anywhere;
  transition:
    background-color var(--t) var(--ease),
    border-color var(--t) var(--ease);
}
.module-item:hover {
  background: var(--surface-2);
}
.module-item[aria-pressed='true'] {
  background: var(--paper);
  border-color: var(--ink);
}
.module-name {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 14px;
  font-weight: 500;
}
.module-item small {
  color: var(--muted-text);
  font-size: 12px;
}
.map {
  padding: 16px;
  background: var(--paper);
  border-radius: var(--r);
  align-self: start;
  min-width: 0;
}
.edge {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 94px minmax(0, 1fr);
  align-items: center;
}
.edge-card {
  display: block;
  width: 100%;
  padding: 12px;
  text-align: left;
  overflow-wrap: anywhere;
  color: var(--ink);
  font-size: 14px;
}
button.edge-card {
  cursor: pointer;
  transition: border-color var(--t) var(--ease);
}
button.edge-card:hover {
  border-color: var(--ink);
}
.edge-missing {
  border-style: dashed;
  background: var(--page);
}
.edge-card small {
  display: block;
  margin-top: 3px;
  color: var(--muted-text);
  font-size: 12px;
}
.arrow {
  color: var(--acid);
  text-align: center;
}
@media (max-width: 840px) {
  .graph {
    grid-template-columns: minmax(0, 1fr);
  }
  .module-list {
    max-height: 190px;
  }
  .map {
    padding: 10px;
  }
  .edge {
    grid-template-columns: minmax(0, 1fr) 60px minmax(0, 1fr);
    font-size: 12px;
  }
  .edge-card {
    padding: 7px;
  }
}
</style>
