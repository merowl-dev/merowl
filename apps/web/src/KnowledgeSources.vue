<script setup lang="ts">
import { computed, ref, onMounted, shallowRef } from 'vue'
import type { CodeBody, CodeFile, KnowledgeKind, ModuleMap } from '@merowl/contracts'
import AskCode from './AskCode.vue'
import { request } from './session'
import { sections } from './sections'
import EmptyState from './design/vue/ui/EmptyState.vue'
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
  <details class="anx-panel sources">
    <summary class="sources__summary">
      仓库扫描与文档导入 · {{ graph?.modules.length ?? 0 }} 个目录 ·
      {{ catalog.filter((f) => f.document).length }} 份文档
    </summary>
    <div v-if="graph?.catalog" class="anx-panel__body anx-stack-4">
      <p class="anx-t-muted anx-t-sm">
        扫描 {{ files.length }} 个授权文件，可用 {{ catalog.length }} 个。二进制和不可解析文本不导入。选择文件查看定义或分段，确认报价后才会调用模型。
      </p>
      <div class="anx-row-3 anx-wrap">
        <input
          class="anx-input filter-input"
          aria-label="筛选扫描结果"
          v-model="filter"
          placeholder="按目录、文件或定义筛选"
        />
        <label class="anx-switch">
          <input type="checkbox" v-model="onlyDocs" />
          <span class="anx-switch__track" aria-hidden="true"></span>
          <span class="anx-t-sm">仅文档</span>
        </label>
      </div>
      <details v-if="!onlyDocs && directories.length" class="disclosure">
        <summary>模块概览 · {{ directories.length }} 个含定义的目录</summary>
        <div class="anx-stack-3 disclosure-body">
          <p class="anx-t-muted anx-t-sm">
            根据静态定义整理，请补写真实职责。目录草稿不绑定单一文件，跨提交后需复核。
          </p>
          <article v-for="m in directories.slice(0, limit)" :key="m.path" class="anx-stack-2 item">
            <p class="anx-t-sm">{{ m.body }}</p>
            <div>
              <button
                type="button"
                class="anx-btn anx-btn--quiet anx-btn--sm"
                @click="emit('module', m.body)"
              >
                起草目录职责
              </button>
            </div>
          </article>
          <div v-if="directories.length > limit">
            <button
              type="button"
              class="anx-btn anx-btn--quiet anx-btn--sm"
              @click="limit += 12"
            >
              更多目录
            </button>
          </div>
        </div>
      </details>
      <div class="grid">
        <div class="anx-stack-2 results">
          <button
            v-for="r in matches.slice(0, limit)"
            class="file-item"
            type="button"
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
          <p v-if="!matches.length" class="anx-t-muted anx-t-sm">无匹配文件</p>
          <div v-if="matches.length > limit">
            <button
              type="button"
              class="anx-btn anx-btn--quiet anx-btn--sm"
              @click="limit += 24"
            >
              继续显示 · 共 {{ matches.length }} 项
            </button>
          </div>
        </div>
        <div v-if="selected" class="anx-stack-4 detail">
          <div>
            <button
              type="button"
              class="anx-btn anx-btn--ghost anx-btn--sm"
              @click="emit('open', selected.fileId, line)"
            >
              {{ selected.path }}:{{ line }} · 查看原文
            </button>
          </div>
          <template v-if="doc">
            <div class="anx-row-2 anx-wrap">
              <button
                type="button"
                class="anx-btn anx-btn--quiet anx-btn--sm"
                :disabled="!page"
                @click="page--"
              >
                上一组
              </button>
              <span class="anx-t-xs anx-t-muted">共 {{ parts.length }} 段</span>
              <button
                type="button"
                class="anx-btn anx-btn--quiet anx-btn--sm"
                :disabled="(page + 1) * 5 >= parts.length"
                @click="page++"
              >
                下一组
              </button>
            </div>
            <article v-for="part in parts.slice(page * 5, page * 5 + 5)" :key="part.offset" class="anx-stack-2 item">
              <span class="anx-t-xs anx-t-muted">第 {{ part.line }} 行</span>
              <p class="anx-t-sm source-text">{{ part.body }}</p>
              <div class="anx-row-2 anx-wrap">
                <button
                  type="button"
                  class="anx-btn anx-btn--ghost anx-btn--sm"
                  @click="importText(part.body, part.line, 'business')"
                >
                  导入草稿
                </button>
                <button
                  type="button"
                  class="anx-btn anx-btn--quiet anx-btn--sm"
                  @click="line = part.line"
                >
                  从此行提取
                </button>
              </div>
            </article>
          </template>
          <div class="anx-field">
            <label class="anx-field__label" for="extract-line">提取定位行</label>
            <input
              id="extract-line"
              class="anx-input"
              type="number"
              min="1"
              :max="selected.content?.split('\n').length"
              v-model.number="line"
            />
          </div>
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
        <EmptyState
          v-else
          icon="file"
          title="选择一个已扫描文件"
          text="导入文档或从源码提取知识。"
        />
      </div>
    </div>
    <p v-else class="anx-panel__body anx-t-muted">旧快照尚无扫描目录，请执行一次增量更新。</p>
  </details>
</template>
<style scoped>
.sources__summary {
  cursor: pointer;
  padding: 20px 24px;
  font-size: 16px;
  font-weight: 600;
  letter-spacing: -0.012em;
  overflow-wrap: anywhere;
}
.sources[open] > .sources__summary {
  border-bottom: 1px solid var(--border);
}
.filter-input {
  flex: 1;
  min-width: min(200px, 100%);
  width: auto;
}
.disclosure > summary {
  cursor: pointer;
  font-size: 14px;
  font-weight: 600;
}
.disclosure-body {
  margin-top: 12px;
}
.item {
  padding-top: 12px;
  border-top: 1px solid var(--border);
}
.source-text {
  white-space: pre-wrap;
}
.grid {
  display: grid;
  grid-template-columns: minmax(180px, 1fr) minmax(0, 2fr);
  gap: 20px;
  align-items: start;
}
.results {
  max-height: 420px;
  overflow: auto;
}
.detail {
  min-width: 0;
}
.file-item {
  width: 100%;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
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
.file-item:hover:not(:disabled) {
  background: var(--surface-2);
}
.file-item[aria-pressed='true'] {
  background: var(--paper);
  border-color: var(--ink);
}
.file-item:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
.file-item small {
  display: block;
  color: var(--muted-text);
  font-size: 12px;
}
@media (max-width: 820px) {
  .sources__summary {
    padding: 16px 20px;
  }
  .grid {
    grid-template-columns: minmax(0, 1fr);
  }
  .results {
    max-height: 220px;
  }
}
</style>
