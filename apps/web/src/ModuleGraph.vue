<script setup lang="ts">
import { computed, onMounted, ref, shallowRef } from 'vue'
import type { ModuleMap, Location, CodeFile } from '@merowl/contracts'
import { request } from './session'
import Icon from './design/vue/ui/Icon.vue'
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
function switchMode(value: typeof mode.value) {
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
  <section class="panel box stack">
    <div class="row wrap">
      <h2>模块地图</h2>
      <small v-if="graph"
        >{{ graph.modules.length }} 个目录 · {{ graph.edges.length }} 条关系{{
          graph.truncated ? '（已截断）' : ''
        }}</small
      >
      <div class="choices end">
        <button :aria-pressed="mode === 'dependency'" @click="switchMode('dependency')">导入依赖</button
        ><button :aria-pressed="mode === 'call'" @click="switchMode('call')">函数调用</button>
      </div>
    </div>
    <p v-if="graph === undefined">正在读取快照…</p>
    <p v-else-if="!graph">这个快照没有关系数据，请先建立或更新源码索引。</p>
    <div v-else class="graph">
      <aside>
        <input class="anx-input" placeholder="过滤模块" aria-label="过滤模块" v-model="filter" />
        <button
          v-for="m in filtered.slice(0, 150)"
          :key="m.path"
          :aria-pressed="selected === m.path"
          @click="pick(m.path)"
        >
          <span class="row"><Icon name="folder" :size="16" />{{ groupName(m.path) }}</span
          ><small>{{ m.files }} 文件 · {{ m.definitions }} 定义</small>
        </button>
        <small v-if="filtered.length > 150">仅显示前 150 项，请缩小过滤范围。</small>
      </aside>
      <div class="stack map">
        <div class="row wrap">
          <b>{{ groupName(selected) }} · {{ related.length }} 条</b
          ><small>来源 → 目标，点击节点回查源码</small>
        </div>
        <p v-if="!related.length">当前模块未提取到此类关系。</p>
        <div v-for="(edge, i) in shown" :key="i" class="edge">
          <button @click="jump(edge.source)">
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
          <button v-if="edge.target" @click="jump(edge.target)">
            <strong>{{ edge.label }}</strong
            ><small>{{ edge.target.path }} : {{ edge.target.line }}</small>
          </button>
          <span v-else>{{ edge.label }}<small>缺少唯一可回查的定义</small></span>
        </div>
        <div class="row wrap">
          <small>虚线表示调用候选。动态分派与重载需人工核实。</small>
          <button v-if="page" class="link end" @click="page--">上一页</button>
          <button v-if="(page + 1) * 6 < related.length" class="link" @click="page++">下一页</button>
        </div>
      </div>
    </div>
  </section>
</template>
<style scoped>
.wrap {
  flex-wrap: wrap;
}
.graph {
  display: grid;
  grid-template-columns: 212px minmax(0, 1fr);
  gap: 20px;
}
aside {
  overflow: auto;
  max-height: 540px;
}
aside button {
  width: 100%;
  margin-top: 6px;
  text-align: left;
  padding: 10px;
  border-radius: 8px;
  overflow-wrap: anywhere;
}
aside button[aria-pressed='true'],
aside button:hover {
  color: var(--purple-text);
  background: var(--soft);
}
.edge {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 94px minmax(0, 1fr);
  align-items: center;
}
.edge button,
.edge > span {
  padding: 12px;
  border: 1px solid var(--border);
  border-radius: 9px;
  background: var(--surface);
  text-align: left;
  overflow-wrap: anywhere;
}
.edge button:hover {
  border-color: var(--violet);
}
.edge > span {
  border-style: dashed;
  background: var(--page);
}
.edge small {
  display: block;
  margin-top: 3px;
}
.arrow {
  color: var(--violet);
  text-align: center;
}
.map {
  background: var(--page);
  border-radius: 12px;
  padding: 16px;
  align-self: start;
}
@media (max-width: 840px) {
  .graph {
    grid-template-columns: minmax(0, 1fr);
  }
  aside {
    max-height: 170px;
  }
  .map {
    padding: 10px;
  }
  .edge {
    grid-template-columns: minmax(0, 1fr) 60px minmax(0, 1fr);
    font-size: 12px;
  }
  .edge button,
  .edge > span {
    padding: 7px;
  }
}
</style>
