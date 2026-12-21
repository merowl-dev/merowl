<script setup lang="ts">
import { ref, computed } from 'vue'
import type { Library, Conflict, Decision } from '@merowl/contracts'
import PanelBlock from './design/vue/ui/PanelBlock.vue'
import EmptyState from './design/vue/ui/EmptyState.vue'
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
function choose(c: Conflict, key: string) {
  if (key === 'first' || key === 'second' || key === 'both' || key === 'neither') prepare(c, key)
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
  <PanelBlock :title="'冲突裁决 · ' + data.conflicts.length">
    <EmptyState
      v-if="!data.conflicts.length"
      icon="shield-check"
      title="当前没有待裁决的规则。"
    />
    <div v-else class="anx-stack-4">
      <p class="anx-t-muted anx-t-sm">
        以下规则暂不参与检索与模型分析。核对条件和来源后选择处理方式，未保留的规则将停用。
      </p>
      <article
        class="anx-stack-3 dispute"
        v-for="c in data.conflicts"
        :key="c.first + c.firstVersion + c.second + c.secondVersion"
      >
        <h3 class="anx-t-h3">{{ c.reason }}</h3>
        <div class="pair">
          <div v-for="(id, i) in [c.first, c.second]" :key="id" class="anx-stack-2 pair-card">
            <strong>{{ i ? 'B' : 'A' }} · v{{ index.get(id)?.version }}</strong>
            <p class="anx-t-sm">{{ index.get(id)?.body }}</p>
            <template v-for="e in [index.get(id)]" :key="e?.id">
              <button
                v-if="e?.fileId && e.line"
                type="button"
                class="anx-btn anx-btn--quiet anx-btn--sm"
                @click="emit('open', e.fileId, e.line)"
              >
                {{ e.path }}:{{ e.line }}
              </button>
              <span v-else class="anx-t-xs anx-t-muted">快照级规则</span>
            </template>
          </div>
        </div>
        <div class="anx-row-2 anx-wrap">
          <button
            v-for="(label, key) in choices"
            :key="key"
            type="button"
            class="anx-btn anx-btn--sm"
            :class="selected === c && outcome === key ? 'anx-btn--primary' : 'anx-btn--ghost'"
            :aria-pressed="selected === c && outcome === key"
            @click="choose(c, key)"
          >
            {{ label }}
          </button>
        </div>
        <form
          class="anx-stack-3"
          v-if="selected === c && outcome"
          @submit.prevent="confirm(c)"
        >
          <div class="anx-field">
            <label class="anx-field__label" :for="'conflict-note-' + c.first + '-' + c.second"
              >裁决依据</label
            >
            <textarea
              :id="'conflict-note-' + c.first + '-' + c.second"
              v-model="note"
              class="anx-textarea"
              rows="2"
              required
              minlength="4"
              maxlength="500"
              placeholder="记录适用条件、例外或核对依据"
            ></textarea>
          </div>
          <p class="anx-t-muted anx-t-xs">
            {{ choices[outcome] }} ·
            {{ outcome === 'both' ? '仅对当前快照和这一对版本有效。' : '停用后不会自动恢复。' }}
          </p>
          <div class="anx-form-actions anx-wrap">
            <button type="submit" class="anx-btn anx-btn--primary" :disabled="busy || note.trim().length < 4">
              确认裁决
            </button>
            <button type="button" class="anx-btn anx-btn--quiet" @click="selected = undefined">
              取消
            </button>
          </div>
        </form>
      </article>
    </div>
    <details v-if="data.decisions.length" class="history">
      <summary>裁决历史 · {{ data.decisions.length }}</summary>
      <div class="anx-stack-3">
        <article v-for="d in data.decisions" :key="d.id" class="anx-stack-2 history-item">
          <b>{{ choices[d.outcome] }} · {{ new Date(d.createdAt).toLocaleString() }}</b>
          <p class="anx-t-sm">{{ d.note }}</p>
          <p v-for="(r, i) in d.pair" :key="r.id" class="anx-t-sm">
            {{ i ? 'B' : 'A' }} · v{{ r.version }} · {{ r.body }}
          </p>
          <span class="anx-t-xs anx-t-muted">裁决人 {{ d.actorId }}</span>
        </article>
      </div>
    </details>
  </PanelBlock>
</template>
<style scoped>
.dispute {
  padding-top: 16px;
  border-top: 1px solid var(--border);
}
.pair {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}
.pair-card {
  padding: 14px;
  border: 1px solid var(--border);
  border-radius: var(--r);
  background: var(--paper);
  overflow-wrap: anywhere;
}
.history {
  margin-top: 20px;
  padding-top: 16px;
  border-top: 1px solid var(--border);
}
.history > summary {
  cursor: pointer;
  font-size: 14px;
  font-weight: 600;
}
.history > summary:hover {
  text-decoration: underline;
  text-underline-offset: 3px;
}
.history-item {
  padding-top: 12px;
  border-top: 1px solid var(--border);
}
@media (max-width: 700px) {
  .pair {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
