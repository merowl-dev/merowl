<script setup lang="ts">
import { computed, ref } from 'vue'
import { pages, names, matches, quote, samples, type State } from './model'
import { ui, go, t } from './state'
import { notify } from './state'
import SegmentedControl from '../design/vue/ui/SegmentedControl.vue'
import Rows from './Rows.vue'
import Report from './Report.vue'
import Glyph from './Glyph.vue'
const emit = defineEmits<{ open: [kind: string]; reset: [] }>()
const workspace = ref(ui.workspace),
  repo = ref(ui.repo)
const query = ref(''),
  filter = ref<State | 'all'>('all'),
  wizard = ref(0),
  mode = ref(ui.mode),
  model = ref(ui.model),
  budget = ref(ui.budget),
  rule = ref(
    ui.rule ||
      t(
        '已发货订单应走售后流程，重复通知不能重复释放库存。|Shipped orders require after-sales handling. Do not release stock twice.',
      ),
  )
const answer = ref(''),
  tested = ref(false),
  sample = ref(128)
const rows = computed(() =>
  matches(ui.rows, query.value).filter(
    (r) =>
      (ui.page === 'tasks' || (ui.page === 'issues' ? r.kind === 'Issue' : r.kind === 'PR')) &&
      (filter.value === 'all' || r.state === filter.value),
  ),
)
const list = computed(() => ['tasks', 'issues', 'prs'].includes(ui.page))
const seg = (values: string[]) => values.map((v) => ({ value: v.split('|')[1]!, label: t(v) }))
const saved = () => notify(t('已保存到本次演示|Saved for this demo'))
function ask() {
  answer.value = /订单|库存|order|stock/i.test(query.value)
    ? ui.pendingRule
      ? t(
          '候选规则尚待确认。请核对超时取消路径与异步补偿。|Pending rule. Check timeout handling and compensation.',
        )
      : ui.rule
    : t(
        '当前样例仅包含订单和库存知识，请尝试询问「库存如何释放」。|This demo covers order cancellation. Try “How is stock released?”',
      )
}
</script>
<template>
  <Report v-if="ui.page === 'report'" />
  <template v-else>
    <div class="pageHeading">
      <h1>{{ t(pages[ui.page][1]) }}</h1>
      <button
        v-if="ui.page === 'repos' || list"
        class="anx-btn primary"
        @click="emit('open', list ? 'new' : 'repo')"
      >
        <Glyph name="plus" />{{ list ? t('新建分析|New analysis') : t('接入仓库|Connect') }}
      </button>
    </div>
    <section v-if="list" class="panel">
      <div class="panelHead flexible">
        <input
          class="anx-input query"
          :aria-label="t('搜索任务|Search tasks')"
          :placeholder="t('按编号、标题或仓库搜索|Search tasks')"
          v-model="query"
        />
        <div class="choices">
          <button :aria-pressed="filter === 'all'" @click="filter = 'all'">{{ t('全部|All') }}</button
          ><button
            v-for="(label, key) in names"
            :key="key"
            :aria-pressed="filter === key"
            @click="filter = key"
          >
            {{ t(label) }}
          </button>
        </div>
      </div>
      <Rows :rows="rows" />
    </section>
    <div v-else-if="ui.page === 'repos'" class="cards">
      <section class="panel box stack" v-for="r in ui.repos" :key="r">
        <span class="ico purple"><Glyph name="folder" /></span>
        <h2>{{ r }}</h2>
        <p class="row"><Glyph name="branch" /> main · {{ ui.sources[r] || 'GitHub' }}</p>
        <small>{{ t('观察模式 · 只读样例|Observe · Read-only sample') }}</small>
        <button
          class="secondary"
          @click="() => { ui.repo = r; emit('open', 'new') }"
        >
          {{ t('分析仓库|Analyze') }} <Glyph name="arrow" />
        </button>
      </section>
    </div>
    <div v-else-if="ui.page === 'bots'" class="split">
      <section class="panel box stack">
        <h2 class="row"><Glyph name="bot" />Merowl Assistant</h2>
        <p>
          {{
            t(
              '工作空间默认模板 · 仅预览策略，不更改现有仓库权限。|Workspace defaults only. Existing grants stay unchanged.',
            )
          }}
        </p>
        <SegmentedControl
          v-model="mode"
          :options="[
            { value: 'observe', label: t('观察|Observe') },
            { value: 'assist', label: t('辅助|Assist') },
            { value: 'auto', label: t('自动|Auto') },
          ]"
        />
        <label
          ><input type="checkbox" v-model="ui.active" />
          {{ t('启用自动分析|Analyze on new issues') }}</label
        >
        <label
          ><input type="checkbox" v-model="ui.questions" />
          {{ t('信息不足时生成追问|Suggest follow-up questions') }}</label
        >
        <button
          class="anx-btn primary"
          @click="() => { ui.mode = mode; saved() }"
        >
          {{ t('保存模板|Save template') }}
        </button>
      </section>
      <section class="panel box stack">
        <h2>{{ t('行为预览|Policy preview') }}</h2>
        <p>
          {{
            !ui.active
              ? t('仅手动触发|Manual only')
              : mode === 'observe'
                ? t('只生成后台报告|Report only')
                : mode === 'assist'
                  ? t('由维护者确认后回复|Require human approval')
                  : t('按授权自动处理|Act within grants')
          }}
        </p>
        <p v-if="ui.questions">
          {{ t('缺失信息时建议补充版本与复现步骤。|Ask for version and steps.') }}
        </p>
        <small>{{ t('演示不会发送任何消息。|No external actions in demo.') }}</small>
      </section>
    </div>
    <div v-else-if="ui.page === 'knowledge'" class="split">
      <section class="panel box stack">
        <h2>{{ t('订单取消与库存释放|Stock release on cancellation') }}</h2>
        <p>
          {{ t('来源|Source') }} ·
          <button class="link" @click="go('report', 128)">Issue #{{ 128 }}</button>
        </p>
        <textarea
          class="anx-textarea"
          v-model="rule"
          rows="4"
          :disabled="!ui.pendingRule"
          maxlength="300"
        ></textarea>
        <button
          v-if="ui.pendingRule"
          class="anx-btn primary"
          :disabled="!rule.trim()"
          @click="() => { ui.pendingRule = false; ui.rule = rule; saved() }"
        >
          {{ t('确认规则|Confirm rule') }}
        </button>
        <button v-else class="secondary" @click="ui.pendingRule = true">
          {{ t('重新复核|Revisit') }}
        </button>
        <small>{{ t('人工确认仅应用于当前演示空间。|Only applied to this demo workspace.') }}</small>
      </section>
      <form class="panel box stack" @submit.prevent="ask">
        <h2>{{ t('项目问答|Ask Merowl') }}</h2>
        <input
          class="anx-input"
          required
          v-model="query"
          :placeholder="t('库存如何释放？|How is stock released?')"
        />
        <button class="secondary"><Glyph name="send" />{{ t('模拟提问|Ask sample') }}</button>
        <p aria-live="polite">{{ answer }}</p>
      </form>
    </div>
    <div v-else-if="ui.page === 'models'" class="split">
      <section class="panel box stack">
        <h2>{{ t('默认模型|Default model') }}</h2>
        <SegmentedControl v-model="model" :options="seg(['本地|Local', 'Lite|Lite', 'Pro|Pro'])" />
        <p>
          {{
            model === 'Local'
              ? t('本地兼容模型，模拟费用为零。|Local simulation is free.')
              : t('模拟云端计价，仅用于预估，无外部请求。|Sample pricing only. No data transfer.')
          }}
        </p>
        <label
          >{{ t('月度预算（元）|Monthly budget (CNY)')
          }}<input type="number" step="0.01" min="0" class="anx-input" v-model.number="budget"
        /></label>
        <button
          class="anx-btn primary"
          :disabled="!Number.isFinite(budget) || budget < ui.spent"
          @click="() => { ui.model = model; ui.budget = budget; saved() }"
        >
          {{ t('保存设置|Save settings') }}
        </button>
        <small v-if="budget < ui.spent">{{ t('预算不能低于已使用金额|Below current usage') }}</small>
      </section>
      <section class="panel box stack">
        <h2>{{ t('本月用量|Monthly usage') }}</h2>
        <h1>¥{{ ui.spent.toFixed(2) }}</h1>
        <progress :value="ui.spent" :max="ui.budget" />
        <p>{{ t('剩余|Available') }} ¥{{ (ui.budget - ui.spent).toFixed(2) }}</p>
        <button class="secondary" @click="go('lab')">{{ t('对比模型|Compare models') }}</button>
      </section>
    </div>
    <section v-else-if="ui.page === 'lab'" class="panel box stack">
      <h2>{{ t('历史模拟 · 双模型对比|Replay · Compare models') }}</h2>
      <p>
        {{
          t(
            '使用同一条样例对比模拟输出。无真实模型调用，不会写入知识库。|Compare mock outputs with the same input. No writes.',
          )
        }}
      </p>
      <div class="choices">
        <button
          v-for="r in samples.slice(0, 3)"
          :key="r.id"
          :aria-pressed="sample === r.id"
          @click="() => { sample = r.id; tested = false }"
        >
          #{{ r.id }} {{ t(r.title) }}
        </button>
      </div>
      <button class="anx-btn primary" @click="tested = !tested">
        {{ tested ? t('收起结果|Hide results') : t('开始对比|Compare') }}
      </button>
      <div v-if="tested" class="split">
        <div v-for="m in ['Lite', 'Pro']" :key="m" class="summary stack">
          <b
            >{{ m }} · ¥{{
              quote(samples.find((x) => x.id === sample)!.title, m, m === 'Pro').cost.toFixed(2)
            }}</b
          >
          <code>{{ samples.find((x) => x.id === sample)!.path }}</code>
          <p>
            {{
              m === 'Pro'
                ? t(samples.find((x) => x.id === sample)!.detail)
                : t('匹配到相关文件，需进一步验证。|Relevant file found. Verify manually.')
            }}
          </p>
        </div>
      </div>
    </section>
    <section v-else-if="ui.page === 'settings'" class="panel box stack">
      <h2>{{ t('偏好设置|Preferences') }}</h2>
      <label
        ><input type="checkbox" v-model="ui.notify" />
        {{ t('任务完成时显示提醒|Notify on task completion') }}</label
      >
      <button class="option" @click="go('setup')">
        {{ t('体验首次初始化与登录|Try setup and sign-in') }}<Glyph name="right" class="end" />
      </button>
      <button class="option" @click="ui.checked = !ui.checked">
        {{ t('模拟环境诊断|Simulate diagnostics') }}<Glyph name="activity" class="end" />
      </button>
      <div v-if="ui.checked" class="summary">
        <p>API · Worker · PostgreSQL · Redis — {{ t('模拟正常|Simulated healthy') }}</p>
        <p>{{ t('模型与平台未连接|Models and platforms disconnected') }}</p>
      </div>
      <button class="secondary" @click="wizard = 1">{{ t('重置模拟数据|Reset demo data') }}</button>
      <button
        v-if="wizard"
        class="anx-btn primary"
        @click="() => { go('home'); $emit('reset') }"
      >
        {{ t('确认清除本次更改|Confirm reset') }}
      </button>
    </section>
    <section v-else-if="ui.page === 'setup'" class="panel box stack intro">
      <span class="ico purple"><Glyph name="spark" /></span>
      <h2>
        {{
          t(
            [
              '初始化工作空间|Set up workspace',
              '配置数据来源|Choose a source',
              '登录 Merowl|Sign in to Merowl',
            ][wizard]!,
          )
        }}
      </h2>
      <p>
        {{
          t(
            '演示使用预设账户，不收集密码，不会创建真实账号。|Demo account only. No password or real sign-up.',
          )
        }}
      </p>
      <div v-if="wizard === 0" class="stack">
        <label
          >{{ t('工作空间名称|Workspace name')
          }}<input v-model.trim="workspace" maxlength="24" class="anx-input"
        /></label>
        <p>{{ t('环境预检通过（模拟）· 默认观察模式|Demo checks passed · Observe only') }}</p>
      </div>
      <div v-else-if="wizard === 1" class="choices">
        <button v-for="r in ui.repos" :key="r" :aria-pressed="repo === r" @click="repo = r">
          {{ r }}
        </button>
      </div>
      <div v-else class="summary">
        <b>Demo Owner · {{ workspace }}</b>
        <p>{{ repo }}</p>
      </div>
      <button
        class="anx-btn primary"
        :disabled="!workspace"
        @click="wizard === 2 ? ((ui.workspace = workspace), (ui.repo = repo), go('home')) : wizard++"
      >
        {{ wizard === 2 ? t('使用演示账号登录|Sign in as demo user') : t('下一步|Continue') }}
      </button>
      <button class="link" @click="go('home')">{{ t('返回工作台|Back to overview') }}</button>
    </section>
  </template>
</template>
