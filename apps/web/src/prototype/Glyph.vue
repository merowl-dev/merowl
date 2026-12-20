<script setup lang="ts">
import Icon from '../design/vue/ui/Icon.vue'
withDefaults(defineProps<{ name: string; size?: number }>(), { size: 18 })
const paths: Record<string, string> = {
  issue: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0 M14 12a2 2 0 1 1-4 0 2 2 0 1 1 4 0',
  pr: 'M7 5a2.2 2.2 0 1 1-4.4 0 2.2 2.2 0 1 1 4.4 0 M7 19a2.2 2.2 0 1 1-4.4 0 2.2 2.2 0 1 1 4.4 0 M4.8 7.2v9.6 M21 19a2.2 2.2 0 1 1-4.4 0 2.2 2.2 0 1 1 4.4 0 M18.8 16.8V9q0-4-4-4H10m3-3-3 3 3 3',
  cpu: 'M5 5h14v14H5ZM9 9h6v6H9ZM9 2v3m6-3v3M9 19v3m6-3v3M2 9h3m-3 6h3M19 9h3m-3 6h3',
  bot: 'M4 8Q4 6 6 6H18Q20 6 20 8V18Q20 20 18 20H6Q4 20 4 18ZM12 6V2H9M9 11v3m6-3v3M2 11v4m20-4v4',
  arrow: 'M5 12h14m-6-6 6 6-6 6',
  right: 'm9 6 6 6-6 6',
  back: 'M19 12H5m6-6-6 6 6 6',
  down: 'm6 9 6 6 6-6',
  bell: 'M4 17h16l-2-3V9a6 6 0 0 0-12 0v5zM10 20q2 3 4 0',
  spark: 'M10 3q0 9 8 9-8 0-8 9 0-9-8-9 8 0 8-9ZM19 2v6m-3-3h6',
  moreUp: 'm5 13 7-7 7 7M12 6v13',
  checkRing: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0m-14 0 3 3 5-6',
  branch: 'M5 3v12m2 4a2 2 0 1 1-4 0 2 2 0 1 1 4 0m14-14a2 2 0 1 1-4 0 2 2 0 1 1 4 0M19 7q0 9-12 10',
  download: 'M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4',
  wallet: 'M20 7H5a2 2 0 0 1 0-4h13v4M3 5v14q0 2 2 2h15V7m1 5h-6v4h6z',
  inbox: 'M3 14 6 4h12l3 10v6H3zm0 0h5l1 3h6l1-3h5',
}
</script>
<template>
  <svg
    v-if="paths[name]"
    :width="size"
    :height="size"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="1.8"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
  >
    <path :d="paths[name]" />
  </svg>
  <Icon v-else :name="name" :size="size" />
</template>
