<script setup lang="ts">
import { names, kinds, type Row } from './model'
import { t, go } from './state'
import Glyph from './Glyph.vue'
defineProps<{ rows: Row[] }>()
</script>
<template>
  <div class="records">
    <div class="line labels">
      <span>{{ t('任务名称|Task') }}</span
      ><span>{{ t('仓库|Repository') }}</span
      ><span>{{ t('状态|Status') }}</span
      ><span>{{ t('更新时间|Updated') }}</span
      ><span />
    </div>
    <button v-for="r in rows" :key="r.id" class="line record" @click="go('report', r.id)">
      <span class="subject"
        ><Glyph
          :name="r.kind === 'PR' ? 'pr' : r.kind === 'Scan' ? 'book' : 'issue'"
          :class="r.kind"
        /><small>#{{ r.id }}</small
        ><span :title="t(r.title)">{{ t(r.title) }}</span></span
      >
      <span class="repo"><Glyph name="folder" :size="15" />{{ r.repo.split('/').pop() }}</span>
      <span class="badge" :class="r.state">{{ t(names[r.state]) }}</span>
      <span class="time">{{ t(r.time) }}</span
      ><Glyph name="right" :size="15" class="faint" />
      <span class="sr">{{ t(kinds[r.kind]) }}</span>
    </button>
    <p v-if="!rows.length" class="empty">
      {{ t('没有匹配的任务，试试其他关键词或筛选项。|No matches. Try another search or filter.') }}
    </p>
  </div>
</template>
