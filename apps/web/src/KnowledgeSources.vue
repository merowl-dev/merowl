<script setup lang="ts">
import { computed, ref, onMounted, shallowRef } from 'vue'
import type { CodeBody, CodeFile, KnowledgeKind, ModuleMap } from '@merowl/contracts'
import AskCode from './AskCode.vue'
import { request } from './session'
import { sections } from './sections'
const props = defineProps<{ api: string; commit: string; files: CodeFile[] }>()
const emit = defineEmits<{
  module: [body: string]
  error: [e: unknown]
  open: [file: string, line: number]
  draft: [kind: KnowledgeKind, body: string, source: { fileId: string; path: string; line: number }]
}>()
const graph = shallowRef<ModuleMap>(),
  filter = ref(''),
  onlyDocs = ref(false),
  limit = ref(12)
const selected = shallowRef<CodeBody>(),
  line = ref(1),
  loading = ref(false),
  page = ref(0)
onMounted(async () => {
  try {
    graph.value = (await request<{ graph: ModuleMap }>(props.api + '/graph')).graph
  } catch (e) {
    emit('error', e)
  }
})
const catalog = computed(() => {
  const ids = new Map(props.files.map((f) => [f.path, f.fileId]))
  return (graph.value?.catalog ?? [])
    .map((row) => ({ ...row, id: ids.get(row.path) }))
    .sort((a, b) => Number(b.document) - Number(a.document) || a.path.localeCompare(b.path))
})
const matches = computed(() =>
  catalog.value.filter(
    (r) =>
      (!onlyDocs.value || r.document) &&
      [r.path, ...r.names].join(' ').toLowerCase().includes(filter.value.trim().toLowerCase()),
  ),
)
const doc = computed(() => catalog.value.find((r) => r.id === selected.value?.fileId)?.document)
const parts = computed(() => (doc.value ? sections(selected.value?.content ?? '') : []))
const directories = computed(() => {
  const names = new Map<string, Set<string>>()
  for (const file of catalog.value) {
    const index = file.path.lastIndexOf('/')
    const key = index < 0 ? '.' : file.path.slice(0, index)
    const group = names.get(key) ?? new Set<string>()
    for (const name of file.names) if (group.size < 4) group.add(name)
    names.set(key, group)
  }
  return (graph.value?.modules ?? [])
    .filter((m) => m.definitions > 0 && m.path.toLowerCase().includes(filter.value.trim().toLowerCase()))
    .map((m) => {
      const labels = Array.from(names.get(m.path) ?? []).join('、')
      return {
        path: m.path,
        body:
          m.path.slice(0, 80) +
          ' 目录包含 ' +
          m.files +
          ' 个文件、' +
          m.definitions +
          ' 个定义。' +
          (labels ? '代表性定义有 ' + labels.slice(0, 160) + '。' : ''),
      }
    })
})
async function pick(id: string, start: number) {
  if (loading.value) return
  loading.value = true
  try {
    selected.value = await request<CodeBody>(props.api + '/files/' + id)
    line.value = start
    page.value = 0
  } catch (e) {
    emit('error', e)
  } finally {
    loading.value = false
  }
}
function importText(body: string, n: number, kind: KnowledgeKind) {
  const file = selected.value
  if (file) emit('draft', kind, body, { fileId: file.fileId, path: file.path, line: n })
}
</script>
<template>
  <details class="panel box sources">
    <summary>
      仓库扫描与文档导入 · {{ graph?.modules.length ?? 0 }} 个目录 ·
      {{ catalog.filter((f) => f.document).length }} 份文档
    </summary>
    <div v-if="graph?.catalog" class="stack">
      <small
        >扫描 {{ files.length }} 个授权文件，可用
        {{ catalog.length }}
        个。二进制和不可解析文本不导入。选择文件查看定义或分段，确认报价后才会调用模型。</small
      >
      <div class="row">
        <input
          class="anx-input"
          aria-label="筛选扫描结果"
          v-model="filter"
          placeholder="按目录、文件或定义筛选"
        /><label><input type="checkbox" v-model="onlyDocs" /> 仅文档</label>
      </div>
      <details v-if="!onlyDocs && directories.length">
        <summary>模块概览 · {{ directories.length }} 个含定义的目录</summary>
        <small>根据静态定义整理，请补写真实职责。目录草稿不绑定单一文件，跨提交后需复核。</small>
        <article v-for="m in directories.slice(0, limit)" :key="m.path">
          <p>{{ m.body }}</p>
          <button class="link" @click="emit('module', m.body)">起草目录职责</button>
        </article>
        <button v-if="directories.length > limit" class="link" @click="limit += 12">更多目录</button>
      </details>
      <div class="grid">
        <div class="stack results">
          <button
            v-for="r in matches.slice(0, limit)"
            class="option"
            :key="r.path"
            :aria-pressed="r.id === selected?.fileId"
            :disabled="loading || !r.id"
            @click="r.id && pick(r.id, r.line)"
          >
            <span
              >{{ r.path
              }}<small>{{ r.document ? '文档' : r.names.join(' · ') || '源码或文本' }}</small></span
            >
          </button>
          <p v-if="!matches.length">无匹配文件</p>
          <button v-if="matches.length > limit" class="link" @click="limit += 24">
            继续显示 · 共 {{ matches.length }} 项
          </button>
        </div>
        <div v-if="selected" class="stack">
          <button class="link" @click="emit('open', selected.fileId, line)">
            {{ selected.path }}:{{ line }} · 查看原文
          </button>
          <template v-if="doc">
            <div class="row">
              <button class="link" :disabled="!page" @click="page--">上一组</button
              ><small>共 {{ parts.length }} 段</small
              ><button class="link" :disabled="(page + 1) * 5 >= parts.length" @click="page++">下一组</button>
            </div>
            <article v-for="part in parts.slice(page * 5, page * 5 + 5)" :key="part.offset">
              <small>第 {{ part.line }} 行</small>
              <p>{{ part.body }}</p>
              <div class="row">
                <button class="secondary" @click="importText(part.body, part.line, 'business')">
                  导入草稿
                </button>
                <button class="link" @click="line = part.line">从此行提取</button>
              </div>
            </article>
          </template>
          <label
            >提取定位行
            <input
              class="anx-input"
              type="number"
              min="1"
              :max="selected.content?.split('\n').length"
              v-model.number="line"
          /></label>
          <AskCode
            :key="selected.fileId"
            extract
            :api="api"
            :file="selected"
            :line="line"
            :commit="commit"
            @open="(id, n) => emit('open', id, n)"
            @error="emit('error', $event)"
            @draft="(d, s) => emit('draft', d.kind, d.body, s)"
          />
        </div>
        <p v-else>选择一个已扫描文件，导入文档或从源码提取知识。</p>
      </div>
    </div>
    <p v-else>旧快照尚无扫描目录，请执行一次增量更新。</p>
  </details>
</template>
<style scoped>
summary {
  cursor: pointer;
  font-weight: 600;
}
.grid {
  display: grid;
  grid-template-columns: minmax(180px, 1fr) minmax(0, 2fr);
  gap: 16px;
  align-items: start;
}
.results {
  max-height: 420px;
  overflow: auto;
}
small {
  display: block;
}
article {
  border-top: 1px solid var(--border);
  padding: 10px 0;
}
.row {
  flex-wrap: wrap;
}
button[aria-pressed='true'] {
  color: var(--purple-text);
  border-color: currentColor;
}
p {
  white-space: pre-wrap;
}
input,
button {
  max-width: 100%;
}
@media (max-width: 820px) {
  .grid {
    grid-template-columns: minmax(0, 1fr);
  }
  .results {
    max-height: 220px;
  }
}
</style>
