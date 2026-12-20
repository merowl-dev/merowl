<script setup lang="ts">
import { computed, ref } from 'vue'
import { pending, ui, t, go } from './state'
import Glyph from './Glyph.vue'
import Rows from './Rows.vue'
const emit = defineEmits<{ open: [kind: string] }>()
const month = ref(false),
  focus = ref(-1),
  type = ref('All')
const stats = computed(
  () =>
    [
      {
        label: 'Issue 分析|Issue analyses',
        icon: 'issue',
        val: month.value ? 482 : 128,
        color: 'purple',
        delta: '18.5%',
        points: [6, 9, 8, 15, 11, 19, 17, 23, 28],
        page: 'issues',
      },
      {
        label: 'PR 审查|PR reviews',
        icon: 'pr',
        val: month.value ? 258 : 64,
        color: 'blue',
        delta: '12.3%',
        points: [7, 6, 11, 16, 11, 14, 19, 17, 25],
        page: 'prs',
      },
      {
        label: '任务完成率|Completion',
        icon: 'checkRing',
        val: month.value ? '96.2%' : '97.8%',
        color: 'green',
        delta: '2.4%',
        points: [9, 17, 14, 20, 22, 18, 19, 23, 25],
        page: 'tasks',
      },
      {
        label: '模型费用|Model cost',
        icon: 'wallet',
        val: month.value ? '¥126.80' : '¥32.60',
        color: 'orange',
        delta: '8.6%',
        points: [21, 16, 22, 18, 14, 16, 9, 12, 6],
        page: 'models',
      },
    ] as const,
)
const dates = computed(() =>
  month.value
    ? ['11/19', '11/24', '11/29', '12/04', '12/09', '12/14', '12/18']
    : ['12/12', '12/13', '12/14', '12/15', '12/16', '12/17', '12/18'],
)
const series = computed(() =>
  month.value
    ? [
        [55, 68, 49, 99, 66, 83, 62],
        [24, 42, 30, 54, 34, 42, 32],
      ]
    : [
        [10, 18, 13, 26, 17, 21, 23],
        [4, 10, 6, 14, 8, 12, 10],
      ],
)
const scale = computed(() => (month.value ? 120 : 30))
function path(vals: readonly number[], w: number, h: number, max: number) {
  const x = w / (vals.length - 1),
    y = (v: number) => h - (v * h) / max
  return vals
    .map((v, i) =>
      i === 0
        ? 'M0 ' + y(v)
        : 'C' + [(i - 0.5) * x, y(vals[i - 1]!), (i - 0.5) * x, y(v), i * x, y(v)].join(' '),
    )
    .join(' ')
}
const filterRows = computed(() =>
  ui.rows.filter((r) => type.value === 'All' || r.kind === type.value).slice(0, 5),
)
</script>
<template>
  <div class="pageHeading">
    <h1>{{ t('工作台|Overview') }}</h1>
    <button
      class="secondary date"
      @click="() => { month = !month; focus = -1 }"
    >
      <Glyph name="calendar" :size="16" />{{
        month ? t('近 30 天|Last 30 days') : t('近 7 天|Last 7 days')
      }}<Glyph name="refresh" :size="13" />
    </button>
    <button class="anx-btn primary" @click="emit('open', 'new')">
      <Glyph name="plus" />{{ t('新建分析|New analysis') }}
    </button>
  </div>
  <div class="stats">
    <button v-for="s in stats" :key="s.page" class="tile panel" :class="s.color" @click="go(s.page)">
      <span class="row"
        ><span class="ico"><Glyph :name="s.icon" :size="17" /></span>{{ t(s.label) }}</span
      >
      <strong>{{ s.val }}</strong>
      <span class="compare"
        ><b :class="{ lower: s.color === 'orange' }"
          >{{ s.color === 'orange' ? '↓' : '↑' }} {{ s.delta }}</b
        >
        {{ t('较上期|vs prior') }}</span
      >
      <svg class="mini" viewBox="-2 -2 94 37" aria-hidden="true">
        <defs>
          <linearGradient :id="s.color" x2="0" y2="1">
            <stop stop-color="currentColor" stop-opacity=".22" />
            <stop offset="1" stop-color="currentColor" stop-opacity="0" />
          </linearGradient>
        </defs>
        <path :d="path(s.points, 90, 31, 30) + 'L90 34H0Z'" :fill="'url(#' + s.color + ')'" />
        <path
          :d="path(s.points, 90, 31, 30)"
          fill="none"
          stroke="currentColor"
          stroke-width="2.1"
          stroke-linecap="round"
        />
      </svg>
    </button>
  </div>
  <div class="split">
    <section class="panel trends">
      <div class="panelHead">
        <h2>{{ t('分析趋势|Analysis trends') }}</h2>
        <div class="legend end"><span>Issue</span><span>PR</span></div>
      </div>
      <div class="plot" @mouseleave="focus = -1" @focusout="focus = -1">
        <div v-for="n in [0, 1, 2, 3]" :key="n" class="axis" :style="{ top: (n * 100) / 3 + '%' }">
          <span>{{ (scale * (3 - n)) / 3 }}</span>
        </div>
        <svg viewBox="0 0 600 160" preserveAspectRatio="none" aria-hidden="true">
          <defs>
            <linearGradient id="fill" x2="0" y2="1">
              <stop stop-color="var(--violet)" stop-opacity=".2" />
              <stop offset="1" stop-color="var(--violet)" stop-opacity=".01" />
            </linearGradient>
          </defs>
          <path :d="path(series[0]!, 600, 160, scale) + 'V160H0Z'" fill="url(#fill)" />
          <path
            v-for="(data, i) in series"
            :key="i"
            :d="path(data, 600, 160, scale)"
            :stroke="i ? 'var(--blue)' : 'var(--violet)'"
            fill="none"
            stroke-width="2.6"
            vector-effect="non-scaling-stroke"
          />
        </svg>
        <button
          v-for="(d, i) in dates"
          :key="d"
          :style="{ left: (i * 100) / 6 + '%' }"
          class="tick"
          :class="{ hot: focus === i }"
          @mouseenter="focus = i"
          @focus="focus = i"
          @click="focus = i"
          :aria-label="d + ' Issue ' + series[0]![i] + ' PR ' + series[1]![i]"
        >
          <span>{{ d }}</span>
          <i
            v-for="(data, j) in series"
            :key="j"
            :style="{
              bottom: (100 * data[i]!) / scale + '%',
              color: j ? 'var(--blue)' : 'var(--violet)',
            }"
          ></i>
        </button>
        <div
          class="hint"
          v-if="focus >= 0"
          :style="{ left: Math.min(74, Math.max(25, (focus * 100) / 6)) + '%' }"
        >
          {{ dates[focus] }} · Issue {{ series[0]![focus] }} · PR {{ series[1]![focus] }}
        </div>
      </div>
    </section>
    <section class="panel todo">
      <div class="panelHead">
        <h2>{{ t('待我处理|Needs attention') }}</h2>
        <small class="count">{{ pending.length + (ui.pendingRule ? 1 : 0) }}</small
        ><button class="link end" @click="emit('open', 'notices')">
          {{ t('查看全部|See all') }}<Glyph name="right" :size="14" />
        </button>
      </div>
      <button
        class="item"
        v-for="r in pending.slice(0, ui.pendingRule ? 2 : 3)"
        :key="r.id"
        @click="go('report', r.id)"
      >
        <span class="ico" :class="r.risk ? 'orange' : 'purple'"
          ><Glyph :name="r.risk ? 'info' : 'issue'"
        /></span>
        <span class="fill"
          ><strong>{{ t(r.title) }}</strong
          ><small>{{ r.kind }} #{{ r.id }} · {{ t('待核实定位|Verify findings') }}</small></span
        ><Glyph name="right" class="faint" :size="15" />
      </button>
      <button v-if="ui.pendingRule" class="item" @click="go('knowledge')">
        <span class="ico blue"><Glyph name="book" /></span
        ><span class="fill"
          ><strong>{{ t('确认订单取消业务规则|Confirm cancellation policy') }}</strong
          ><small>{{ t('知识库 · 待确认|Knowledge · Review') }}</small></span
        ><Glyph name="right" :size="15" class="faint" />
      </button>
      <p v-if="!ui.pendingRule && !pending.length" class="empty">
        {{ t('已处理全部待办|All caught up') }}
      </p>
    </section>
  </div>
  <section class="panel recent">
    <div class="panelHead">
      <h2>{{ t('最近任务|Recent tasks') }}</h2>
      <div class="filters">
        <button
          v-for="k in ['All', 'Issue', 'PR']"
          :key="k"
          :aria-pressed="type === k"
          @click="type = k"
        >
          {{ k === 'All' ? t('全部|All') : k }}
        </button>
      </div>
      <button class="link end" @click="go('tasks')">
        {{ t('查看全部|See all') }}<Glyph name="right" :size="14" />
      </button>
    </div>
    <Rows :rows="filterRows" />
  </section>
</template>
