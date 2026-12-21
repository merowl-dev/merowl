<script setup lang="ts">
import { ref } from 'vue'
import { request } from './session'
import Icon from './design/vue/ui/Icon.vue'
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
    <button type="button" class="anx-btn anx-btn--quiet anx-btn--sm" :aria-expanded="open" @click="view">
      <Icon name="file" />{{ path }} · 第 {{ line }} 行
    </button>
    <div v-if="open && doc" class="anx-stack-2 material-doc">
      <span class="anx-t-xs anx-t-muted"
        >已保存正文 · <span class="anx-t-mono">{{ doc.digest.slice(0, 12) }}</span></span
      >
      <pre class="anx-code anx-code--wrap">{{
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
.external > .anx-btn {
  max-width: 100%;
  height: auto;
  min-height: 32px;
  padding-block: 6px;
  white-space: normal;
  text-align: left;
}
.material-doc {
  margin-top: 8px;
}
.material-doc .anx-code {
  max-height: 180px;
  overflow: auto;
}
</style>
