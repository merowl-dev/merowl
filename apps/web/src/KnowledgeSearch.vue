<script setup lang="ts">
import MaterialLink from './MaterialLink.vue'
import { ref, watch } from 'vue'
import type { KnowledgeRef } from '@merowl/contracts'
import { request } from './session'
import PanelBlock from './design/vue/ui/PanelBlock.vue'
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
  <PanelBlock title="混合检索">
    <div class="anx-stack-4">
      <form class="anx-row-3 anx-wrap search-form" @submit.prevent="find">
        <input
          class="anx-input search-input"
          v-model="phrase"
          :disabled="pending"
          aria-label="混合检索"
          maxlength="160"
          placeholder="输入业务描述、文件路径或函数名"
        /><button type="submit" class="anx-btn anx-btn--primary" :disabled="pending || !phrase.trim()">
          检索知识
        </button>
      </form>
      <p class="anx-t-muted anx-t-sm">
        仅检索当前快照中可引用的知识。融合关键词、文件、符号和本地概念向量，不调用模型。
      </p>
      <template v-if="result">
        <p role="status" class="anx-t-sm anx-t-strong">
          命中 {{ result.total }} 条{{ result.total > 50 ? '，展示前 50 条' : '' }}
        </p>
        <div class="anx-stack-3">
          <article v-for="r in result.items" :key="r.id" class="anx-stack-2 result-item">
            <div class="anx-row-2 anx-wrap">
              <span class="anx-badge anx-badge--neutral">v{{ r.version }}</span>
              <span class="anx-t-xs anx-t-muted">{{ r.channels?.join(' · ') }}</span>
              <span class="anx-t-xs anx-t-muted anx-push">融合分 {{ r.score }}</span>
            </div>
            <p class="anx-t-sm">{{ r.body }}</p>
            <div class="anx-row-2 anx-wrap">
              <MaterialLink
                v-if="r.materialId"
                :id="r.materialId"
                :path="r.path"
                :line="r.line"
                :api="api"
                @error="emit('error', $event)"
              />
              <button
                v-if="r.fileId && r.line"
                type="button"
                class="anx-btn anx-btn--quiet anx-btn--sm"
                @click="emit('open', r.fileId, r.line)"
              >
                {{ r.path }}:{{ r.line }}
              </button>
            </div>
          </article>
        </div>
      </template>
    </div>
  </PanelBlock>
</template>
<style scoped>
.search-input {
  flex: 1;
  min-width: min(180px, 100%);
  width: auto;
}
.result-item {
  padding-top: 14px;
  border-top: 1px solid var(--border);
}
</style>
