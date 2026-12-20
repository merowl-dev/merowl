<script setup lang="ts">
import MaterialLink from './MaterialLink.vue'
import { ref, watch } from 'vue'
import type { KnowledgeRef } from '@merowl/contracts'
import { request } from './session'
const props = defineProps<{ api: string }>()
const emit = defineEmits<{ open: [file: string, line: number]; error: [e: unknown] }>()
const phrase = ref(''),
  result = ref<{ items: KnowledgeRef[]; total: number }>(),
  pending = ref(false)
watch(phrase, () => (result.value = undefined))
async function find() {
  if (pending.value || !phrase.value.trim()) return
  pending.value = true
  try {
    result.value = await request(props.api + '/knowledge/search', 'POST', { query: phrase.value.trim() })
  } catch (e) {
    emit('error', e)
  } finally {
    pending.value = false
  }
}
</script>
<template>
  <section class="panel box stack">
    <h3>混合检索</h3>
    <form class="row" @submit.prevent="find">
      <input
        class="anx-input"
        v-model="phrase"
        :disabled="pending"
        aria-label="混合检索"
        maxlength="160"
        placeholder="输入业务描述、文件路径或函数名"
      /><button class="anx-btn primary" :disabled="pending || !phrase.trim()">检索知识</button>
    </form>
    <small>仅检索当前快照中可引用的知识。融合关键词、文件、符号和本地概念向量，不调用模型。</small>
    <template v-if="result"
      ><b role="status">命中 {{ result.total }} 条{{ result.total > 50 ? '，展示前 50 条' : '' }}</b>
      <article v-for="r in result.items" :key="r.id">
        <div class="row">
          <b>v{{ r.version }}</b
          ><small>{{ r.channels?.join(' · ') }}</small
          ><small class="end">融合分 {{ r.score }}</small>
        </div>
        <p>{{ r.body }}</p>
        <MaterialLink
          v-if="r.materialId"
          :id="r.materialId"
          :path="r.path"
          :line="r.line"
          :api="api"
          @error="emit('error', $event)"
        />
        <button class="link" v-if="r.fileId && r.line" @click="emit('open', r.fileId, r.line)">
          {{ r.path }}:{{ r.line }}
        </button>
      </article>
    </template>
  </section>
</template>
<style scoped>
.row {
  flex-wrap: wrap;
}
input {
  flex: 1;
  min-width: min(150px, 100%);
}
article {
  border-top: 1px solid var(--border);
  padding-top: 12px;
}
b {
  color: var(--purple-text);
}
p {
  margin: 6px 0;
}
</style>
