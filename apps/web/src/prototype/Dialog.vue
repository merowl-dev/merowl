<script setup lang="ts">
import { inject, ref, computed } from 'vue'
import { OVERLAY_KEY, overlayState } from '../design/vue/overlay/manager'
import ModalShell from '../design/vue/overlay/ModalShell.vue'
import SegmentedControl from '../design/vue/ui/SegmentedControl.vue'
import Glyph from './Glyph.vue'
import { ui, go, t, start, pending } from './state'
import { quote, pages, matches, type Page } from './model'
import { notify } from './state'
const props = defineProps<{ kind: string }>()
const { close } = inject(OVERLAY_KEY)!
const titles: Record<string, string> = {
  new: '新建分析|New analysis',
  repo: '接入仓库|Connect repository',
  notices: '待我处理|Inbox',
  workspace: '工作空间|Workspace',
  profile: '个人账号|Account',
  search: '快速查找|Quick search',
}
const search = ref(''),
  input = ref(''),
  name = ref('demo/inventory'),
  source = ref('local'),
  level = ref('standard'),
  analysisKind = ref('Issue'),
  selected = ref(ui.repo),
  model = ref(ui.model),
  preview = ref(false)
const result = computed(() => matches(ui.rows, search.value))
const links = computed(() =>
  (Object.keys(pages) as Page[]).filter(
    (k) => k !== 'report' && pages[k][1].toLowerCase().includes(search.value.toLowerCase()),
  ),
)
const cost = computed(() => quote(input.value, model.value, level.value === 'deep'))
const valid = computed(
  () =>
    /^[a-zA-Z0-9_-]+\/[a-zA-Z0-9_-]+$/.test(name.value) &&
    !ui.repos.some((r) => r.toLowerCase() === name.value.toLowerCase()),
)
const choices = (keys: string[]) => keys.map((k) => ({ label: t(k), value: k.split('|').pop()! }))
function jump(page: Page, id?: number) {
  close()
  go(page, id)
}
function submit() {
  if (overlayState.entries.at(-1)?.closing) return
  if (props.kind === 'search') {
    if (result.value[0]) jump('report', result.value[0].id)
    else if (links.value[0]) jump(links.value[0])
    return
  }
  if (props.kind === 'repo' && valid.value) {
    ui.repos.unshift(name.value)
    ui.repo = name.value
    ui.sources[name.value] = source.value
    jump('repos')
    notify(t('已模拟接入，默认观察模式|Connected in observation mode'))
  } else if (props.kind === 'new' && input.value.trim()) {
    if (!preview.value) {
      preview.value = true
      return
    }
    if (ui.spent + cost.value.cost > ui.budget) return
    close()
    start(
      input.value.trim().replaceAll('|', '/'),
      analysisKind.value === 'Issue' ? 'Issue' : 'PR',
      selected.value,
      model.value,
      cost.value.cost,
    )
  }
}
</script>
<template>
  <ModalShell :title="preview ? t('确认运行|Confirm run') : t(titles[kind]!)">
    <form class="stack" autocomplete="off" @submit.prevent="submit">
      <template v-if="kind === 'search'">
        <input
          data-autofocus
          class="anx-input"
          :aria-label="t('搜索|Search')"
          :placeholder="t('搜索编号、任务、仓库或页面|Find tasks, repositories or pages')"
          v-model="search"
        />
        <button
          type="button"
          class="option"
          v-for="r in result.slice(0, 4)"
          :key="r.id"
          @click="jump('report', r.id)"
        >
          #{{ r.id }} {{ t(r.title) }}
        </button>
        <button type="button" class="option" v-for="k in links" :key="k" @click="jump(k)">
          <Glyph :name="pages[k][0]" />{{ t(pages[k][1]) }}
        </button>
        <span v-if="!links.length && !result.length">{{ t('没有匹配项|No matches') }}</span>
      </template>
      <template v-if="kind === 'new'">
        <template v-if="!preview">
          <label>{{ t('仓库|Repository') }}</label>
          <div class="choices">
            <button
              type="button"
              v-for="r in ui.repos"
              :key="r"
              :aria-pressed="selected === r"
              @click="selected = r"
            >
              {{ r }}
            </button>
          </div>
          <SegmentedControl v-model="analysisKind" :options="choices(['Issue', 'PR'])" />
          <label
            >{{ t('任务描述|Task description')
            }}<textarea
              data-autofocus
              required
              class="anx-textarea"
              v-model="input"
              rows="3"
              maxlength="180"
              :placeholder="t('例如：升级后保存按钮一直加载|Describe the issue or change')"
            ></textarea>
          </label>
          <SegmentedControl
            v-model="level"
            :options="[
              { label: t('标准分析|Standard'), value: 'standard' },
              { label: t('深入分析|Extended'), value: 'deep' },
            ]"
          />
        </template>
        <template v-else
          ><b>{{ selected }} · main @ a82f139</b>
          <p>{{ input }}</p>
          <label>{{ t('模型|Model') }}</label>
          <SegmentedControl v-model="model" :options="choices(['本地|Local', 'Lite', 'Pro'])" />
          <div class="summary">
            <b>{{ t('预估费用|Estimate') }} ¥{{ cost.cost.toFixed(2) }}</b>
            <p>
              {{ cost.tokens }} tokens ·
              {{ level === 'deep' ? t('深入分析|Extended') : t('标准分析|Standard') }}
            </p>
            <p>{{ t('预算剩余|Budget left') }} ¥{{ (ui.budget - ui.spent).toFixed(2) }}</p>
          </div>
          <span class="warn" v-if="ui.spent + cost.cost > ui.budget">{{
            t('超过模拟预算，请选择本地模型或缩小范围。|Over budget. Select Local or reduce scope.')
          }}</span>
        </template>
        <p class="caption">
          {{
            t(
              '仅使用本页模拟数据，不读源码、不外发、不扣费、不写回平台。|In-memory demo. No code access, data transfer, charges or platform writes.',
            )
          }}
        </p>
        <div class="row">
          <button type="button" class="secondary" @click="preview ? (preview = false) : close()">
            {{ preview ? t('返回修改|Edit') : t('取消|Cancel') }}
          </button>
          <button
            class="anx-btn primary end"
            :disabled="!input.trim() || (preview && ui.spent + cost.cost > ui.budget)"
          >
            {{ preview ? t('开始模拟|Run simulation') : t('预览费用|Preview cost') }}
          </button>
        </div>
      </template>
      <template v-if="kind === 'repo'">
        <SegmentedControl
          v-model="source"
          :options="[
            { value: 'local', label: t('本地 Git|Local Git') },
            { value: 'github', label: 'GitHub' },
          ]"
        />
        <label
          >{{ t('仓库标识|Repository name')
          }}<input class="anx-input" data-autofocus v-model.trim="name" maxlength="44" required
        /></label>
        <p v-if="!valid" class="warn">
          {{ t('请填写未接入的 组织/仓库，仅字母、数字、短横和下划线。|Enter a unique owner/repo.') }}
        </p>
        <p class="caption">
          {{
            source === 'local'
              ? t('演示已授权的只读挂载。|Simulate a read-only mount.')
              : t('模拟 GitHub App 授权。|Simulate a GitHub App grant.')
          }}
          {{ t('使用 main 分支，不实际连接仓库。|Branch main. No connection will be made.') }}
        </p>
        <button class="anx-btn primary" :disabled="!valid">{{ t('模拟接入|Connect demo') }}</button>
      </template>
      <template v-if="kind === 'notices'">
        <button
          type="button"
          class="option"
          v-for="r in pending"
          :key="r.id"
          @click="jump('report', r.id)"
        >
          #{{ r.id }} {{ t(r.title) }}
        </button>
        <button v-if="ui.pendingRule" class="option" type="button" @click="jump('knowledge')">
          {{ t('确认订单取消业务规则|Confirm cancellation policy') }}
        </button>
        <p v-if="!pending.length && !ui.pendingRule">{{ t('没有待处理任务|All caught up') }}</p>
      </template>
      <template v-if="kind === 'workspace' || kind === 'profile'">
        <b>Demo Owner · {{ ui.workspace }}</b>
        <p>{{ ui.repos.length }} {{ t('个仓库 · 所有者|repositories · Owner') }}</p>
        <button type="button" class="option" @click="jump('repos')">
          {{ t('管理项目仓库|Manage repositories') }}
        </button>
        <button type="button" class="option" @click="jump('settings')">
          {{ t('偏好设置|Preferences') }}
        </button>
        <button type="button" class="option" @click="jump('setup')">
          {{ t('体验初始化与登录|Try setup and sign-in') }}
        </button>
      </template>
    </form>
  </ModalShell>
</template>
