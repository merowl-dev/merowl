<script setup lang="ts">
import MaterialLink from './MaterialLink.vue'
import { computed, watch, ref, onMounted, shallowRef } from 'vue'
import type { Library, ModuleMap } from '@merowl/contracts'
import { request } from './session'
const props = defineProps<{ data: Library; api: string }>()
const emit = defineEmits<{ open: [id: string, n: number]; review: []; error: [e: unknown] }>()
function turn(n: number) {
  page.value = n
  selected.value = ''
}
function jump(id: string) {
  query.value = ''
  selected.value = id
  page.value = Math.max(0, Math.floor(rows.value.findIndex((r) => r.id === id) / 8))
}
const graph = shallowRef<ModuleMap>(),
  query = ref(''),
  selected = ref(''),
  page = ref(0)
const labels = { module: '模块职责', architecture: '架构约束', business: '业务规则', style: '编码规范' }
const rows = computed(() => props.data.entries.filter((e) => e.active || e.reason))
const results = computed(() =>
  rows.value.filter((e) =>
    [e.path, e.body, labels[e.kind]].join(' ').toLowerCase().includes(query.value.toLowerCase()),
  ),
)
const focus = computed(
  () => results.value.find((e) => e.id === selected.value) ?? results.value[page.value * 8],
)
const conflicts = computed(() =>
  props.data.conflicts.filter((c) => c.first === focus.value?.id || c.second === focus.value?.id),
)
const similar = ref<string[]>([])
let sequence = 0
watch(
  focus,
  async (e) => {
    const stamp = ++sequence
    similar.value = []
    if (!e || e.reason || conflicts.value.length) return
    try {
      const response = await request<{ items: { id: string; channels?: string[] }[] }>(
        props.api + '/knowledge/search',
        'POST',
        { query: Array.from(e.body).slice(0, 80).join('') },
      )
      if (stamp === sequence)
        similar.value = response.items
          .filter((r) => r.id !== e.id && r.channels?.includes('概念向量'))
          .slice(0, 4)
          .map((r) => r.id)
    } catch (err) {
      if (stamp === sequence) emit('error', err)
    }
  },
  { immediate: true },
)
const links = computed(() => {
  const e = focus.value
  if (!e) return []
  const conflictIds = new Set(conflicts.value.flatMap((c) => [c.first, c.second]))
  const same = (r: Library['entries'][number]) =>
    e.materialId ? e.materialId === r.materialId : !!e.fileId && e.fileId === r.fileId
  const related = rows.value
    .filter((r) => r.id !== e.id && (conflictIds.has(r.id) || same(r) || similar.value.includes(r.id)))
    .map((r) => ({
      entry: r,
      title: r.body,
      reason: conflictIds.has(r.id) ? '冲突' : same(r) ? '相同来源' : '概念相近 · 待核实',
    }))
  const edges = (graph.value?.edges ?? []).flatMap((edge) => {
    if (!edge.target || !e.fileId) return []
    const out = edge.source.path === e.path
    if (!out && edge.target.path !== e.path) return []
    const target = out ? edge.target : edge.source
    return [
      {
        entry: undefined,
        title: target.path + ':' + target.line + ' · ' + edge.label,
        reason: (out ? '出向' : '入向') + (edge.kind === 'dependency' ? '依赖' : '调用候选'),
      },
    ]
  })
  return [...related, ...edges]
})
const visible = computed(() => links.value.slice(0, 6))
const height = computed(() => Math.max(160, visible.value.length * 76))
onMounted(async () => {
  try {
    graph.value = (await request<{ graph: ModuleMap }>(props.api + '/graph')).graph
  } catch (e) {
    emit('error', e)
  }
})
</script>
<template>
  <section class="panel box stack map">
    <h3>知识关系图</h3>
    <small
      >选取一条规则，查看来源、共享依据、相近概念、冲突和静态调用候选。箭头表示从来源到知识再到关联项的阅读顺序。</small
    >
    <input
      class="anx-input"
      v-model.trim="query"
      @input="turn(0)"
      aria-label="查找关系节点"
      placeholder="搜索规则、类型或来源"
    />
    <div class="row">
      <button class="link" :disabled="!page" @click="turn(page - 1)">上一页</button
      ><small>共 {{ results.length }} 条</small
      ><button class="link" :disabled="(page + 1) * 8 >= results.length" @click="turn(page + 1)">
        下一页
      </button>
    </div>
    <div class="row">
      <button
        class="secondary"
        v-for="r in results.slice(page * 8, page * 8 + 8)"
        :key="r.id"
        :title="r.body"
        :aria-pressed="focus?.id === r.id"
        @click="selected = r.id"
      >
        {{ r.body.slice(0, 16) }}{{ r.body.length > 16 ? '…' : '' }}
      </button>
    </div>
    <template v-if="focus">
      <div class="network" :style="{ '--height': height + 'px' }">
        <svg aria-hidden="true" :viewBox="'0 0 1000 ' + height" preserveAspectRatio="none">
          <defs>
            <marker
              id="arrow-kb"
              viewBox="0 0 10 10"
              refX="9"
              refY="5"
              markerWidth="6"
              markerHeight="6"
              orient="auto"
            >
              <path d="M0 0L10 5L0 10Z" fill="currentColor" />
            </marker>
          </defs>
          <path
            :d="'M230 ' + height / 2 + ' H330'"
            marker-end="url(#arrow-kb)"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
          />
          <path
            v-for="(r, i) in visible"
            :key="i"
            :d="
              'M630 ' +
              height / 2 +
              ' C680 ' +
              height / 2 +
              ' 680 ' +
              ((i + 0.5) * height) / visible.length +
              ' 730 ' +
              ((i + 0.5) * height) / visible.length
            "
            marker-end="url(#arrow-kb)"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
          />
        </svg>
        <div class="node">
          <small>来源</small
          ><button
            class="link"
            v-if="focus.fileId && focus.line"
            @click="emit('open', focus.fileId, focus.line)"
          >
            {{ focus.path }}:{{ focus.line }}
          </button>
          <MaterialLink
            v-else-if="focus.materialId"
            :key="focus.materialId"
            :id="focus.materialId"
            :path="focus.path"
            :line="focus.line"
            :api="api"
            @error="emit('error', $event)"
          />
          <p v-else>{{ focus.path ?? '当前快照' }} {{ focus.line ? '· 第 ' + focus.line + ' 行' : '' }}</p>
        </div>
        <div class="node mainnode">
          <b>{{ labels[focus.kind] }} · v{{ focus.version }}</b>
          <p>{{ focus.body }}</p>
          <small>{{ focus.reason ? '待复核' : conflicts.length ? '待裁决' : '可引用' }}</small>
        </div>
        <div class="relations">
          <div class="node" v-for="(link, i) in visible" :key="i" :title="link.title">
            <small>{{ link.reason }}</small>
            <button class="link" v-if="link.entry" @click="jump(link.entry.id)">
              {{ link.title }}</button
            ><span v-else>{{ link.title }}</span>
          </div>
          <small v-if="!links.length">暂无直接关联项</small>
        </div>
      </div>
      <details v-if="links.length">
        <summary>全部关联 · {{ links.length }}</summary>
        <p v-for="(link, i) in links" :key="i">{{ link.reason }} · {{ link.title }}</p>
      </details>
      <small v-if="graph?.truncated">代码图谱达到索引上限，部分依赖未展示。</small>
      <button v-if="focus.reason || conflicts.length" class="secondary" @click="emit('review')">
        前往复核
      </button>
    </template>
    <p v-else>没有匹配的知识，先在扫描与导入中确认规则。</p>
  </section>
</template>
<style scoped>
.row {
  flex-wrap: wrap;
}
.map {
  overflow-wrap: anywhere;
}
button {
  max-width: 100%;
}
.network {
  display: grid;
  grid-template-columns: 23% 30% 27%;
  justify-content: space-between;
  align-items: center;
  position: relative;
  min-height: var(--height);
}
svg {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  color: var(--purple-text);
  opacity: 0.7;
  pointer-events: none;
}
.node {
  padding: 12px;
  border-radius: 12px;
  background: var(--surface);
  border: 1px solid var(--border);
  min-width: 0;
  position: relative;
}
.mainnode,
button[aria-pressed='true'] {
  color: var(--purple-text);
  border-color: currentColor;
}
small {
  display: block;
}
.relations {
  display: grid;
  grid-auto-rows: 1fr;
  height: 100%;
  align-items: center;
}
.relations button,
.relations span {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 100%;
  white-space: nowrap;
}
p {
  margin: 6px 0;
}
@media (max-width: 760px) {
  .network {
    display: flex;
    flex-direction: column;
    align-items: stretch;
    gap: 12px;
  }
  .relations {
    gap: 8px;
  }
  .node:before {
    content: '↓ ';
    color: var(--purple-text);
  }
  svg {
    display: none;
  }
}
</style>
