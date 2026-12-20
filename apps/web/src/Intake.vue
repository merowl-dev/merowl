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
  <div class="stack intake">
    <details class="panel box">
      <summary>外部资料 · {{ materials.length }} 份</summary>
      <div class="stack">
        <small
          >本机解析 UTF-8 TXT、Markdown、DOCX 正文、带文字层的 PDF。单文件 8 MiB、100 页、4
          万字符以内。请先检查授权和敏感信息。</small
        >
        <input
          type="file"
          aria-label="选择外部资料"
          :disabled="busy"
          accept=".md,.markdown,.pdf,.docx,.txt"
          @change="read"
        />
        <div class="row">
          <button class="secondary" v-for="m in materials" :key="m.id" :disabled="busy" @click="show(m)">
            {{ m.name }} · {{ m.digest.slice(0, 8) }}
          </button>
        </div>
        <template v-if="content">
          <b>{{ name }} · {{ content.length }} 字符</b>
          <template v-if="!selectedDoc">
            <label
              >文本预览与脱敏<textarea v-model="content" class="anx-textarea" rows="6" maxlength="40000" />
            </label>
            <small
              >仅保存文件名及上方文本到当前快照，空间所有者和管理员可见。不会上传原文件或调用模型。</small
            >
            <button class="secondary" :disabled="busy || content.trim().length < 4" @click="save">
              确认保存资料
            </button>
          </template>
          <template v-else>
            <div class="row">
              <button class="link" :disabled="first === 0" @click="first -= 5">上一组</button
              ><small>共 {{ parts.length }} 段</small
              ><button class="link" :disabled="first + 5 >= parts.length" @click="first += 5">下一组</button>
            </div>
            <article v-for="p in parts.slice(first, first + 5)" :key="p.offset">
              <small>第 {{ p.line }} 行</small>
              <p>{{ p.body }}</p>
              <button class="link" @click="emit('manual', selectedDoc.id, name, p.line, p.body)">
                导入知识草稿
              </button>
            </article>
          </template>
        </template>
      </div>
    </details>
    <details open class="panel box">
      <summary>批量 AI 提取 · 已选 {{ checked.length }} / 32</summary>
      <div class="stack">
        <small
          >按目录筛选扫描结果，每项取定位行起最多 20 行、2600
          字节。每页可单独建批，请在启动前核对所有选段。旧索引没有目录时先增量更新。</small
        >
        <div class="row">
          <input
            v-model.trim="filter"
            @input="offset = 0"
            class="anx-input"
            placeholder="筛选目录、文件或资料"
            aria-label="批量筛选"
          /><button
            class="secondary"
            @click="checked = visible.map(({ id, line, material }) => ({ id, line, material }))"
          >
            仅选本页</button
          ><button class="link" @click="checked = []">清空选择</button>
        </div>
        <div class="row">
          <button class="link" :disabled="!offset" @click="offset -= 32">上一页</button
          ><small>{{ readable.length ? offset + 1 : 0 }} / {{ readable.length }} 项</small
          ><button class="link" :disabled="offset + 32 >= readable.length" @click="offset += 32">
            下一页
          </button>
        </div>
        <div class="selection">
          <div v-for="r in visible" :key="r.id" class="row">
            <label
              ><input
                type="checkbox"
                :disabled="checked.length >= 32 && !checked.some((x) => x.id === r.id)"
                :checked="checked.some((x) => x.id === r.id)"
                @change="toggle(r)"
              />
              {{ r.material ? '资料 · ' : '' }}{{ r.name }}</label
            >
            <label class="end" v-for="item in checked.filter((x) => x.id === r.id)" :key="item.id"
              >定位行 <input type="number" class="anx-input" min="1" max="1000000" v-model.number="item.line"
            /></label>
          </div>
        </div>
        <div class="row">
          <button
            class="secondary"
            v-for="m in models"
            :key="m.id"
            :aria-pressed="model === m.id"
            @click="model = m.id"
          >
            {{ m.model }} · {{ m.credentialName ?? '免密' }} · {{ m.endpoint }}
          </button>
        </div>
        <small v-if="!models.length">启用模型后可提取，手动导入不需要模型。</small>
        <button class="anx-btn primary" :disabled="busy || !checked.length || !model" @click="plan">
          生成批次预览
        </button>
      </div>
    </details>
    <p v-if="feedback" role="status">{{ feedback }}</p>
    <details v-if="history.length" class="panel box">
      <summary>我的批次 · 最近 {{ history.length }} 个</summary>
      <button v-for="b in history" :key="b.id" class="option" :disabled="busy" @click="openBatch(b.id)">
        {{ new Date(b.createdAt).toLocaleString() }} · {{ b.model }} · {{ b.count }} 项 ·
        {{ b.id.slice(0, 8) }}
      </button>
    </details>
    <section v-if="batch" class="panel box stack">
      <div class="row">
        <h3>批次 {{ batch.id.slice(0, 8) }} · {{ batch.count }} 项</h3>
        <button class="link end" :disabled="busy" @click="openBatch(batch.id)">刷新进度</button>
      </div>
      <b>{{ batch.model }} · {{ batch.endpoint }}</b>
      <p>
        预计输入 {{ batch.rows.reduce((sum, r) => sum + r.estimate, 0) }} Token · 每项最多输出 512 Token ·
        总预留 ¥{{ Number(batch.total) }}
      </p>
      <small
        >启动前报价有效 10 分钟。启动后 24
        小时内可暂停和继续。暂停或取消不会撤回已经发送的内容。遇失败或未知费用请核账并取消剩余任务。</small
      >
      <progress :value="done" :max="batch.count" />
      <div role="status">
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
      <details v-for="r in batch.rows" :key="r.id">
        <summary>{{ task[r.status] }} · {{ r.evidence[0]?.path }} · ¥{{ Number(r.reserved) }}</summary>
        <p v-if="r.failure">{{ r.failure }}</p>
        <small
          >第 {{ r.evidence[0]?.line }}–{{ r.evidence[0]?.endLine }} 行 · 实际费用
          {{ r.cost === null ? '待确定' : '¥' + Number(r.cost) }}</small
        >
        <pre>{{ r.evidence[0]?.excerpt }}</pre>
        <p>{{ r.answer }}</p>
        <small v-if="r.result?.drafts?.length"
          >已审核 {{ Object.keys(r.reviews).length }} / {{ r.result.drafts.length }} 条</small
        >
      </details>
      <template v-if="batch.status === 'preview'">
        <small>确认将上述全部选段、相对路径或资料名称发送到所示端点。请检查数据授权与费用。</small>
        <button class="anx-btn primary" :disabled="busy" @click="control('start')">确认发送并启动</button>
      </template>
      <div v-if="work" class="row">
        <button
          v-if="!blocked && batch.status === 'running'"
          class="secondary"
          :disabled="busy"
          @click="control('pause')"
        >
          暂停批次</button
        ><button
          v-if="!blocked && batch.status === 'paused'"
          class="secondary"
          :disabled="busy"
          @click="control('resume')"
        >
          继续批次</button
        ><button class="link" :disabled="busy" @click="control('cancel')">取消未发送项</button>
      </div>
      <template v-if="drafts.length">
        <h3>候选审核 · {{ drafts.length }}</h3>
        <small>核对选段和类型，人工勾选后方可入库。已确认内容对管理员和所有者可见。</small>
        <label
          ><input type="checkbox" :checked="chosen.length === drafts.length" @change="selectAll" />
          全选候选</label
        >
        <article v-for="d in drafts" :key="d.id + d.index" class="stack">
          <label><input type="checkbox" v-model="d.selected" /> {{ d.ref }}</label>
          <div class="row">
            <button
              class="secondary"
              v-for="(label, key) in kindNames"
              :key="key"
              :aria-pressed="d.kind === key"
              @click="d.kind = key"
            >
              {{ label }}
            </button>
          </div>
          <textarea aria-label="候选正文" v-model="d.body" class="anx-textarea" rows="2" maxlength="300" />
        </article>
        <div class="row">
          <button
            class="anx-btn primary"
            :disabled="busy || !chosen.length || chosen.some((d) => d.body.trim().length < 4)"
            @click="review(true)"
          >
            确认所选入库</button
          ><button class="secondary" :disabled="busy || !chosen.length" @click="review(false)">
            忽略所选
          </button>
        </div></template
      >
    </section>
  </div>
</template>
<style scoped>
summary {
  cursor: pointer;
  font-weight: 600;
  color: var(--purple-text);
  margin-bottom: 8px;
}
.selection {
  max-height: 300px;
  overflow: auto;
}
.selection > .row,
article {
  border-top: 1px solid var(--border);
  padding: 10px 0;
}
.row {
  flex-wrap: wrap;
}
button,
input,
progress {
  max-width: 100%;
}
input[type='number'] {
  width: 88px;
}
pre,
p {
  margin: 4px 0;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
[aria-pressed='true'] {
  color: var(--purple-text);
  border-color: currentColor;
}
progress {
  width: 100%;
  accent-color: var(--purple-text);
}
</style>
