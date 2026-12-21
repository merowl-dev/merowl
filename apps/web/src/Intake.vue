<script setup lang="ts">
import { choicesFor, type ModelList } from './model-routing'
import { computed, ref, onMounted, onBeforeUnmount } from 'vue'
import type {
  Batch,
  BatchHeader,
  Material,
  Model,
  CodeFile,
  ModuleMap,
  SourceSelection,
  KnowledgeKind,
  Endpoint,
} from '@merowl/contracts'
import { request, RequestError } from './session'
import { parseDocument } from './import-document'
import { sections } from './sections'
import AlertBox from './design/vue/ui/AlertBox.vue'
import Icon from './design/vue/ui/Icon.vue'
const props = defineProps<{ api: string; files: CodeFile[] }>()
const emit = defineEmits<{
  error: [e: unknown]
  refresh: []
  manual: [id: string, name: string, line: number, body: string]
}>()
const base = props.api + '/batches',
  docs = props.api + '/materials'
const materials = ref<Material[]>([]),
  history = ref<BatchHeader[]>([]),
  batch = ref<Batch>(),
  models = ref<Model[]>([]),
  model = ref(''),
  busy = ref(false),
  feedback = ref(''),
  content = ref(''),
  name = ref(''),
  selectedDoc = ref<Material>(),
  filter = ref(''),
  first = ref(0),
  offset = ref(0)
const checked = ref<SourceSelection[]>([]),
  catalog = ref<ModuleMap['catalog']>([])
const readable = computed(() => {
  const ids = new Map(props.files.map((f) => [f.path, f.fileId]))
  return [
    ...materials.value.map((x) => ({ id: x.id, name: x.name, line: 1, material: true })),
    ...(catalog.value ?? []).flatMap((r) => {
      const id = ids.get(r.path)
      return id ? [{ id, name: r.path, line: r.line, material: false }] : []
    }),
  ].filter((x) => x.name.toLowerCase().includes(filter.value.toLowerCase()))
})
const visible = computed(() => readable.value.slice(offset.value, offset.value + 32))
const parts = computed(() => sections(content.value))
type Draft = { id: string; index: number; kind: KnowledgeKind; body: string; ref: string; selected: boolean }
const drafts = ref<Draft[]>([])
const chosen = computed(() => drafts.value.filter((d) => d.selected))
const status = { preview: '等待授权', running: '运行中', paused: '已暂停', cancelled: '已取消' }
const task = {
  preview: '预览',
  queued: '等待提取',
  sending: '提取中',
  unknown: '待核账',
  done: '完成',
  failed: '未完成',
}
const kindNames = { module: '模块职责', business: '业务规则', architecture: '架构约束', style: '编码规范' }
const blocked = computed(() =>
  batch.value?.rows.some(
    (r) => r.status === 'failed' || r.status === 'unknown' || (r.status === 'done' && r.cost === null),
  ),
)
const work = computed(() => batch.value?.rows.some((r) => r.status === 'queued' || r.status === 'sending'))
const done = computed(() => batch.value?.rows.filter((r) => r.status === 'done').length ?? 0)
const feedbackTone = computed(() =>
  feedback.value.startsWith('资料已保存') ||
  feedback.value.startsWith('已确认') ||
  feedback.value.startsWith('已忽略')
    ? 'ok'
    : 'danger',
)
let timer: number | undefined,
  disposed = false
onBeforeUnmount(() => {
  disposed = true
  clearTimeout(timer)
})
const words: Record<string, string> = {
  ESTIMATE_STALE: '状态或报价已变化，请刷新批次。',
  VERSION_MISMATCH: '资料或知识重复，或候选已经处理。请刷新并核对选择。',
  NO_EVIDENCE: '选段为空、过长或来源不可用，请调整定位行。',
  BUDGET_EXHAUSTED: '整批预留超出预算，未启动。',
  BINDING_CHANGED: '仓库任务绑定已变化，请刷新后重新选择模型。',
  CREDENTIAL_CHANGED: '凭证已停用或轮换，请刷新并重新预览。',
  MODEL_DISABLED: '模型已停用。',
}
async function run(fn: () => Promise<void>) {
  if (busy.value) return
  busy.value = true
  feedback.value = ''
  try {
    await fn()
  } catch (e) {
    if (e instanceof RequestError && [401, 403, 404].includes(e.status)) emit('error', e)
    else
      feedback.value =
        e instanceof RequestError
          ? (words[e.code] ?? '操作未完成，请刷新核对。')
          : '无法解析或请求失败，请检查文件、服务及限制。'
  } finally {
    busy.value = false
    schedule()
  }
}
function schedule() {
  clearTimeout(timer)
  if (!disposed && batch.value && work.value && !blocked.value && batch.value.status === 'running')
    timer = window.setTimeout(() => openBatch(batch.value?.id ?? ''), 2500)
}
async function list() {
  history.value = (await request<{ items: BatchHeader[] }>(base)).items
}
async function loadDocs() {
  materials.value = (await request<{ items: Material[] }>(docs)).items
}
onMounted(() =>
  run(async () => {
    const result = await request<ModelList>(props.api.split('/repositories/')[0] + '/models')
    models.value = choicesFor(result, props.api, 'batch')
    model.value = models.value[0]?.id ?? ''
    catalog.value = (await request<{ graph: ModuleMap | null }>(props.api + '/graph')).graph?.catalog
    await loadDocs()
    await list()
  }),
)
function update(b: Batch) {
  const previous = batch.value?.id === b.id ? drafts.value : []
  batch.value = b
  drafts.value = b.rows.flatMap((r) =>
    (r.result?.drafts ?? []).flatMap((d, index) => {
      if (r.reviews[index]) return []
      const existing = previous.find((x) => x.id === r.id && x.index === index)
      const proof = r.evidence[0]
      return existing
        ? [existing]
        : [
            {
              id: r.id,
              index,
              kind: d.kind,
              body: d.body,
              ref: proof?.path + ':' + proof?.line,
              selected: false,
            },
          ]
    }),
  )
}
function openBatch(id: string) {
  void run(async () => update(await request<Batch>(base + '/' + id)))
}
function read(event: Event) {
  const target = event.target
  if (!(target instanceof HTMLInputElement)) return
  const file = target.files?.[0]
  target.value = ''
  if (!file) return
  void run(async () => {
    selectedDoc.value = undefined
    content.value = ''
    name.value = file.name
    first.value = 0
    content.value = await parseDocument(file)
  })
}
function save() {
  void run(async () => {
    const item = await request<{ id: string }>(docs, 'POST', { name: name.value, content: content.value })
    await loadDocs()
    selectedDoc.value = materials.value.find((m) => m.id === item.id)
    feedback.value = '资料已保存，可直接导入草稿或加入批次。'
  })
}
function show(m: Material) {
  void run(async () => {
    const item = await request<{ content: string }>(docs + '/' + m.id)
    content.value = item.content
    name.value = m.name
    selectedDoc.value = m
    first.value = 0
  })
}
function toggle(row: SourceSelection) {
  if (checked.value.some((x) => x.id === row.id)) checked.value = checked.value.filter((x) => x.id !== row.id)
  else if (checked.value.length < 32)
    checked.value.push({ id: row.id, material: row.material, line: row.line })
}
function plan() {
  void run(async () => {
    update(await request<Batch>(base + '/estimate', 'POST', { modelId: model.value, items: checked.value }))
    await list()
  })
}
function control(action: string) {
  const b = batch.value
  if (!b) return
  void run(async () => {
    update(
      await request<Batch>(base + '/' + b.id + '/control', 'POST', {
        action,
        version: b.version,
        confirmed: true,
      }),
    )
    await list()
  })
}
function selectAll() {
  const yes = chosen.value.length !== drafts.value.length
  for (const d of drafts.value) d.selected = yes
}
function setKind(d: Draft, k: string) {
  if (k in kindNames) d.kind = k as KnowledgeKind
}
function review(accept: boolean) {
  const b = batch.value
  if (!b) return
  void run(async () => {
    const items = chosen.value.map(({ id, index, body, kind }) => ({ id, index, body, kind }))
    update(await request<Batch>(base + '/' + b.id + '/review', 'POST', { items, accept }))
    emit('refresh')
    feedback.value = accept ? '已确认入库，冲突规则将暂停引用。' : '已忽略所选候选。'
  })
}
</script>
<template>
  <div class="anx-stack-4 intake">
    <details class="anx-panel sources">
      <summary class="sources__summary">外部资料 · {{ materials.length }} 份</summary>
      <div class="anx-panel__body anx-stack-4">
        <p class="anx-t-muted anx-t-sm">
          本机解析 UTF-8 TXT、Markdown、DOCX 正文、带文字层的 PDF。单文件 8 MiB、100 页、4
          万字符以内。请先检查授权和敏感信息。
        </p>
        <label class="anx-btn anx-btn--ghost anx-btn--sm file-btn" :class="{ 'file-btn--disabled': busy }">
          <Icon name="file" :size="14" /> 选择外部资料
          <input
            class="file-input"
            type="file"
            aria-label="选择外部资料"
            :disabled="busy"
            accept=".md,.markdown,.pdf,.docx,.txt"
            @change="read"
          />
        </label>
        <div class="anx-row-2 anx-wrap">
          <button
            type="button"
            v-for="m in materials"
            :key="m.id"
            class="anx-btn anx-btn--sm choice-btn"
            :class="selectedDoc?.id === m.id ? 'anx-btn--primary' : 'anx-btn--ghost'"
            :aria-pressed="selectedDoc?.id === m.id"
            :disabled="busy"
            @click="show(m)"
          >
            {{ m.name }} · {{ m.digest.slice(0, 8) }}
          </button>
        </div>
        <template v-if="content">
          <b class="anx-t-sm">{{ name }} · {{ content.length }} 字符</b>
          <template v-if="!selectedDoc">
            <div class="anx-field">
              <label class="anx-field__label" for="intake-content">文本预览与脱敏</label>
              <textarea
                id="intake-content"
                v-model="content"
                class="anx-textarea"
                rows="6"
                maxlength="40000"
              />
            </div>
            <p class="anx-t-muted anx-t-xs">
              仅保存文件名及上方文本到当前快照，空间所有者和管理员可见。不会上传原文件或调用模型。
            </p>
            <div>
              <button
                type="button"
                class="anx-btn anx-btn--primary"
                :disabled="busy || content.trim().length < 4"
                @click="save"
              >
                <span v-if="busy" class="anx-btn__spinner" aria-hidden="true"></span>
                确认保存资料
              </button>
            </div>
          </template>
          <template v-else>
            <div class="anx-row-2 anx-wrap">
              <button
                type="button"
                class="anx-btn anx-btn--quiet anx-btn--sm"
                :disabled="first === 0"
                @click="first -= 5"
              >
                上一组
              </button>
              <span class="anx-t-xs anx-t-muted">共 {{ parts.length }} 段</span>
              <button
                type="button"
                class="anx-btn anx-btn--quiet anx-btn--sm"
                :disabled="first + 5 >= parts.length"
                @click="first += 5"
              >
                下一组
              </button>
            </div>
            <article v-for="p in parts.slice(first, first + 5)" :key="p.offset" class="anx-stack-2 item">
              <small class="anx-t-xs anx-t-muted">第 {{ p.line }} 行</small>
              <p class="anx-t-sm source-text">{{ p.body }}</p>
              <div>
                <button
                  type="button"
                  class="anx-btn anx-btn--quiet anx-btn--sm"
                  @click="emit('manual', selectedDoc.id, name, p.line, p.body)"
                >
                  导入知识草稿
                </button>
              </div>
            </article>
          </template>
        </template>
      </div>
    </details>
    <details open class="anx-panel sources">
      <summary class="sources__summary">批量 AI 提取 · 已选 {{ checked.length }} / 32</summary>
      <div class="anx-panel__body anx-stack-4">
        <p class="anx-t-muted anx-t-sm">
          按目录筛选扫描结果，每项取定位行起最多 20 行、2600
          字节。每页可单独建批，请在启动前核对所有选段。旧索引没有目录时先增量更新。
        </p>
        <div class="anx-row-2 anx-wrap">
          <input
            v-model.trim="filter"
            @input="offset = 0"
            class="anx-input filter-input"
            placeholder="筛选目录、文件或资料"
            aria-label="批量筛选"
          />
          <button
            type="button"
            class="anx-btn anx-btn--ghost anx-btn--sm"
            @click="checked = visible.map(({ id, line, material }) => ({ id, line, material }))"
          >
            仅选本页
          </button>
          <button type="button" class="anx-btn anx-btn--quiet anx-btn--sm" @click="checked = []">
            清空选择
          </button>
        </div>
        <div class="anx-row-2 anx-wrap">
          <button
            type="button"
            class="anx-btn anx-btn--quiet anx-btn--sm"
            :disabled="!offset"
            @click="offset -= 32"
          >
            上一页
          </button>
          <span class="anx-t-xs anx-t-muted">
            {{ readable.length ? offset + 1 : 0 }} / {{ readable.length }} 项
          </span>
          <button
            type="button"
            class="anx-btn anx-btn--quiet anx-btn--sm"
            :disabled="offset + 32 >= readable.length"
            @click="offset += 32"
          >
            下一页
          </button>
        </div>
        <div class="anx-stack-2 selection">
          <div v-for="r in visible" :key="r.id" class="selection-row">
            <label class="anx-checkline">
              <input
                type="checkbox"
                :disabled="checked.length >= 32 && !checked.some((x) => x.id === r.id)"
                :checked="checked.some((x) => x.id === r.id)"
                @change="toggle(r)"
              />
              <span class="anx-checkline__text">
                {{ r.material ? '资料 · ' : '' }}{{ r.name }}
              </span>
            </label>
            <label
              class="anx-row-2 line-field"
              v-for="item in checked.filter((x) => x.id === r.id)"
              :key="item.id"
            >
              <span class="anx-t-xs anx-t-muted">定位行</span>
              <input
                type="number"
                class="anx-input line-input"
                min="1"
                max="1000000"
                aria-label="定位行"
                v-model.number="item.line"
              />
            </label>
          </div>
        </div>
        <div class="anx-row-2 anx-wrap">
          <button
            type="button"
            class="anx-btn anx-btn--sm choice-btn"
            :class="model === m.id ? 'anx-btn--primary' : 'anx-btn--ghost'"
            v-for="m in models"
            :key="m.id"
            :aria-pressed="model === m.id"
            @click="model = m.id"
          >
            {{ m.model }} · {{ m.credentialName ?? '免密' }} · {{ m.endpoint }}
          </button>
        </div>
        <p v-if="!models.length" class="anx-t-muted anx-t-xs">启用模型后可提取，手动导入不需要模型。</p>
        <div>
          <button
            type="button"
            class="anx-btn anx-btn--primary"
            :disabled="busy || !checked.length || !model"
            @click="plan"
          >
            <span v-if="busy" class="anx-btn__spinner" aria-hidden="true"></span>
            生成批次预览
          </button>
        </div>
      </div>
    </details>
    <div v-if="feedback" role="status">
      <AlertBox :tone="feedbackTone" :text="feedback" />
    </div>
    <details v-if="history.length" class="anx-panel sources">
      <summary class="sources__summary">我的批次 · 最近 {{ history.length }} 个</summary>
      <div class="anx-panel__body anx-stack-2">
        <button
          v-for="b in history"
          :key="b.id"
          type="button"
          class="anx-btn anx-btn--ghost anx-btn--sm anx-btn--block choice-btn"
          :disabled="busy"
          @click="openBatch(b.id)"
        >
          {{ new Date(b.createdAt).toLocaleString() }} · {{ b.model }} · {{ b.count }} 项 ·
          {{ b.id.slice(0, 8) }}
        </button>
      </div>
    </details>
    <section v-if="batch" class="anx-panel">
      <div class="anx-panel__body anx-stack-4">
        <div class="anx-row-2 anx-wrap">
          <h3 class="anx-t-h3">批次 {{ batch.id.slice(0, 8) }} · {{ batch.count }} 项</h3>
          <button
            type="button"
            class="anx-btn anx-btn--quiet anx-btn--sm anx-push"
            :disabled="busy"
            @click="openBatch(batch.id)"
          >
            刷新进度
          </button>
        </div>
        <b class="anx-t-sm">{{ batch.model }} · {{ batch.endpoint }}</b>
        <p class="anx-t-sm">
          预计输入 {{ batch.rows.reduce((sum, r) => sum + r.estimate, 0) }} Token · 每项最多输出 512 Token ·
          总预留 ¥{{ Number(batch.total) }}
        </p>
        <p class="anx-t-muted anx-t-xs">
          启动前报价有效 10 分钟。启动后 24
          小时内可暂停和继续。暂停或取消不会撤回已经发送的内容。遇失败或未知费用请核账并取消剩余任务。
        </p>
        <progress class="budget-progress" :value="done" :max="batch.count" />
        <div role="status" class="anx-t-sm">
          {{
            batch.status === 'cancelled'
              ? '已取消'
              : blocked
                ? '已中止'
                : done === batch.count
                  ? '已完成'
                  : status[batch.status]
          }}
          · 已完成 {{ done }} / {{ batch.count }} · 新候选 {{ drafts.length }} 条 · 无候选
          {{ batch.rows.filter((r) => r.status === 'done' && !r.result?.drafts?.length).length }} 项
        </div>
        <details v-for="r in batch.rows" :key="r.id" class="disclosure">
          <summary>
            {{ task[r.status] }} · {{ r.evidence[0]?.path }} · ¥{{ Number(r.reserved) }}
          </summary>
          <div class="anx-stack-2 disclosure-body">
            <AlertBox v-if="r.failure" tone="danger" :text="r.failure" />
            <small class="anx-t-xs anx-t-muted">
              第 {{ r.evidence[0]?.line }}–{{ r.evidence[0]?.endLine }} 行 · 实际费用
              {{ r.cost === null ? '待确定' : '¥' + Number(r.cost) }}
            </small>
            <pre class="anx-code anx-code--wrap">{{ r.evidence[0]?.excerpt }}</pre>
            <p class="anx-t-sm source-text">{{ r.answer }}</p>
            <small v-if="r.result?.drafts?.length" class="anx-t-xs anx-t-muted">
              已审核 {{ Object.keys(r.reviews).length }} / {{ r.result.drafts.length }} 条
            </small>
          </div>
        </details>
        <template v-if="batch.status === 'preview'">
          <AlertBox
            tone="warn"
            text="确认将上述全部选段、相对路径或资料名称发送到所示端点。请检查数据授权与费用。"
          />
          <div>
            <button type="button" class="anx-btn anx-btn--primary" :disabled="busy" @click="control('start')">
              <span v-if="busy" class="anx-btn__spinner" aria-hidden="true"></span>
              确认发送并启动
            </button>
          </div>
        </template>
        <div v-if="work" class="anx-row-2 anx-wrap">
          <button
            v-if="!blocked && batch.status === 'running'"
            type="button"
            class="anx-btn anx-btn--ghost anx-btn--sm"
            :disabled="busy"
            @click="control('pause')"
          >
            暂停批次
          </button>
          <button
            v-if="!blocked && batch.status === 'paused'"
            type="button"
            class="anx-btn anx-btn--ghost anx-btn--sm"
            :disabled="busy"
            @click="control('resume')"
          >
            继续批次
          </button>
          <button
            type="button"
            class="anx-btn anx-btn--danger-quiet anx-btn--sm"
            :disabled="busy"
            @click="control('cancel')"
          >
            取消未发送项
          </button>
        </div>
        <template v-if="drafts.length">
          <h3 class="anx-t-h3">候选审核 · {{ drafts.length }}</h3>
          <p class="anx-t-muted anx-t-sm">核对选段和类型，人工勾选后方可入库。已确认内容对管理员和所有者可见。</p>
          <label class="anx-checkline">
            <input type="checkbox" :checked="chosen.length === drafts.length" @change="selectAll" />
            <span class="anx-checkline__text">全选候选</span>
          </label>
          <article v-for="d in drafts" :key="d.id + d.index" class="anx-stack-3 item">
            <label class="anx-checkline">
              <input type="checkbox" v-model="d.selected" />
              <span class="anx-checkline__text">{{ d.ref }}</span>
            </label>
            <div class="anx-row-2 anx-wrap">
              <button
                type="button"
                class="anx-btn anx-btn--sm"
                :class="d.kind === key ? 'anx-btn--primary' : 'anx-btn--ghost'"
                v-for="(label, key) in kindNames"
                :key="key"
                :aria-pressed="d.kind === key"
                @click="setKind(d, key)"
              >
                {{ label }}
              </button>
            </div>
            <div class="anx-field">
              <label class="anx-field__label" :for="'draft-body-' + d.id + '-' + d.index">候选正文</label>
              <textarea
                :id="'draft-body-' + d.id + '-' + d.index"
                aria-label="候选正文"
                v-model="d.body"
                class="anx-textarea"
                rows="2"
                maxlength="300"
              />
            </div>
          </article>
          <div class="anx-row-2 anx-wrap">
            <button
              type="button"
              class="anx-btn anx-btn--primary"
              :disabled="busy || !chosen.length || chosen.some((d) => d.body.trim().length < 4)"
              @click="review(true)"
            >
              <span v-if="busy" class="anx-btn__spinner" aria-hidden="true"></span>
              确认所选入库
            </button>
            <button
              type="button"
              class="anx-btn anx-btn--ghost anx-btn--sm"
              :disabled="busy || !chosen.length"
              @click="review(false)"
            >
              忽略所选
            </button>
          </div>
        </template>
      </div>
    </section>
  </div>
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
.file-btn {
  position: relative;
  overflow: hidden;
  align-self: flex-start;
}
.file-btn:focus-within {
  outline: 2px solid var(--focus);
  outline-offset: 2px;
}
.file-btn--disabled {
  opacity: 0.5;
  pointer-events: none;
}
.file-input {
  position: absolute;
  width: 1px;
  height: 1px;
  opacity: 0;
  overflow: hidden;
}
.filter-input {
  flex: 1;
  min-width: min(200px, 100%);
  width: auto;
}
.selection {
  max-height: 320px;
  overflow: auto;
}
.selection-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 12px;
  border-top: 1px solid var(--border);
  padding: 10px 0;
}
.selection-row .anx-checkline {
  min-width: 0;
}
.line-field {
  flex: 0 0 auto;
}
.line-input {
  width: 96px;
}
.item {
  border-top: 1px solid var(--border);
  padding-top: 12px;
}
.source-text {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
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
.budget-progress {
  width: 100%;
  accent-color: var(--acid);
}
.disclosure > summary {
  cursor: pointer;
  font-size: 14px;
  font-weight: 600;
  overflow-wrap: anywhere;
}
.disclosure-body {
  margin-top: 12px;
}
.anx-checkline input:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
@media (max-width: 640px) {
  .sources__summary {
    padding: 16px 18px;
    font-size: 15px;
  }
}
</style>
