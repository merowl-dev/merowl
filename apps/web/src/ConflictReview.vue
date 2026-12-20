<script setup lang="ts">
import { ref, computed } from 'vue'
import type { Library, Conflict, Decision } from '@merowl/contracts'
const props = defineProps<{ data: Library; busy: boolean }>()
const emit = defineEmits<{ open: [id: string, n: number]; resolve: [action: object] }>()
const choices = { first: '保留 A', second: '保留 B', both: '两条并存', neither: '全部停用' }
const index = computed(() => new Map(props.data.entries.map((e) => [e.id, e])))
const selected = ref<Conflict>(),
  outcome = ref<Decision['outcome']>(),
  note = ref('')
function prepare(c: Conflict, o: Decision['outcome']) {
  selected.value = c
  outcome.value = o
  note.value = ''
}
function confirm(c: Conflict) {
  if (!outcome.value || selected.value !== c) return
  const { first, second, firstVersion, secondVersion } = c
  emit('resolve', {
    action: 'resolve',
    first,
    second,
    firstVersion,
    secondVersion,
    outcome: outcome.value,
    note: note.value.trim(),
  })
}
</script>
<template>
  <section class="panel box stack disputes">
    <h3>冲突裁决 · {{ data.conflicts.length }}</h3>
    <p v-if="!data.conflicts.length">当前没有待裁决的规则。</p>
    <small v-else>以下规则暂不参与检索与模型分析。核对条件和来源后选择处理方式，未保留的规则将停用。</small>
    <article
      class="stack"
      v-for="c in data.conflicts"
      :key="c.first + c.firstVersion + c.second + c.secondVersion"
    >
      <b>{{ c.reason }}</b>
      <div class="pair">
        <div v-for="(id, i) in [c.first, c.second]" :key="id">
          <strong>{{ i ? 'B' : 'A' }} · v{{ index.get(id)?.version }}</strong>
          <p>{{ index.get(id)?.body }}</p>
          <template v-for="e in [index.get(id)]" :key="e?.id">
            <button class="link" v-if="e?.fileId && e.line" @click="emit('open', e.fileId, e.line)">
              {{ e.path }}:{{ e.line }}
            </button>
            <small v-else>快照级规则</small>
          </template>
        </div>
      </div>
      <div class="row">
        <button
          v-for="(label, key) in choices"
          :key="key"
          class="secondary"
          :aria-pressed="selected === c && outcome === key"
          @click="prepare(c, key)"
        >
          {{ label }}
        </button>
      </div>
      <form class="stack" v-if="selected === c && outcome" @submit.prevent="confirm(c)">
        <label
          >裁决依据<textarea
            v-model="note"
            class="anx-textarea"
            rows="2"
            required
            minlength="4"
            maxlength="500"
            placeholder="记录适用条件、例外或核对依据"
          ></textarea>
        </label>
        <small
          >{{ choices[outcome] }} ·
          {{ outcome === 'both' ? '仅对当前快照和这一对版本有效。' : '停用后不会自动恢复。' }}</small
        >
        <div class="row">
          <button class="anx-btn primary" :disabled="busy || note.trim().length < 4">确认裁决</button
          ><button type="button" class="link" @click="selected = undefined">取消</button>
        </div>
      </form>
    </article>
    <details v-if="data.decisions.length">
      <summary>裁决历史 · {{ data.decisions.length }}</summary>
      <article v-for="d in data.decisions" :key="d.id">
        <b>{{ choices[d.outcome] }} · {{ new Date(d.createdAt).toLocaleString() }}</b>
        <p>{{ d.note }}</p>
        <p v-for="(r, i) in d.pair" :key="r.id">{{ i ? 'B' : 'A' }} · v{{ r.version }} · {{ r.body }}</p>
        <small>裁决人 {{ d.actorId }}</small>
      </article>
    </details>
  </section>
</template>
<style scoped>
.pair {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}
.pair > div {
  padding: 14px;
  border: 1px solid var(--border);
  border-radius: 10px;
}
article {
  border-top: 1px solid var(--border);
  padding: 14px 0;
}
p {
  margin: 6px 0;
}
summary {
  cursor: pointer;
}
.row {
  flex-wrap: wrap;
}
[aria-pressed='true'],
strong {
  color: var(--purple-text);
  border-color: currentColor;
}
@media (max-width: 700px) {
  .pair {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
