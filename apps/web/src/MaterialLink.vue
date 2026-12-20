<script setup lang="ts">
import { ref } from 'vue'
import { request } from './session'
const props = defineProps<{ api: string; id: string; line: number | null; path: string | null }>()
const emit = defineEmits<{ error: [e: unknown] }>()
const open = ref(false),
  doc = ref<{ content: string; digest: string }>()
async function view() {
  if (open.value) {
    open.value = false
    return
  }
  try {
    doc.value = await request(props.api + '/materials/' + props.id)
    open.value = true
  } catch (e) {
    emit('error', e)
  }
}
</script>
<template>
  <div class="external">
    <button type="button" class="link" :aria-expanded="open" @click="view">
      {{ path }} · 第 {{ line }} 行
    </button>
    <div v-if="open && doc">
      <small>已保存正文 · {{ doc.digest.slice(0, 12) }}</small>
      <pre>{{
        doc.content
          .split('\n')
          .slice(Math.max(0, (line ?? 1) - 1), (line ?? 1) + 19)
          .join('\n')
      }}</pre>
    </div>
  </div>
</template>
<style scoped>
.external {
  overflow-wrap: anywhere;
  min-width: 0;
}
button {
  white-space: normal;
  text-align: left;
  max-width: 100%;
}
pre {
  font: inherit;
  white-space: pre-wrap;
  margin: 8px 0;
  max-height: 180px;
  overflow: auto;
}
</style>
