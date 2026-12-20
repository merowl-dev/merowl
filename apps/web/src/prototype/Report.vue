<script setup lang="ts">
import { computed, ref } from 'vue'
import { ui, go, t, current as r, download, start } from './state'
import { names, evidence } from './model'
import { notify } from './state'
import Glyph from './Glyph.vue'
const rating = ref(r.value.feedback || ''),
  reason = ref(r.value.note || ''),
  show = ref(true),
  confirmed = ref(false)
const level = computed(() =>
  r.value.sample
    ? 'L0'
    : r.value.id === 82
      ? ''
      : r.value.kind === 'PR'
        ? t('静态审查|Static review')
        : 'L2',
)
function feedback() {
  r.value.feedback = rating.value
  r.value.note = reason.value
  r.value.state = 'done'
  if (reason.value.trim()) ui.notes.push('#' + r.value.id + ' · ' + reason.value)
  notify(t('反馈已记录，原始结论未改变|Saved without changing the finding'))
}
</script>
<template>
  <button class="link" @click="go(ui.from)"><Glyph name="back" />{{ t('返回|Back') }}</button>
  <div class="pageHeading reportTitle">
    <h1>#{{ r.id }} {{ t(r.title) }}</h1>
    <span class="badge" :class="r.state">{{ t(names[r.state]) }}</span>
  </div>
  <p class="sub">
    {{ r.repo }} · {{ r.kind }} · main @ {{ r.version || 'a82f139' }} ·
    {{ t('模拟报告 · 仅内部可见|Simulation · Internal only') }}
  </p>
  <section
    v-if="r.state === 'running' || r.state === 'stopped' || r.state === 'failed'"
    class="panel box stack"
    aria-live="polite"
  >
    <h2>
      {{
        r.state === 'running'
          ? t('正在检索证据并核对引用…|Checking evidence…')
          : r.state === 'failed'
            ? t(r.detail)
            : t('已停止分析|Analysis cancelled')
      }}
    </h2>
    <button v-if="r.state === 'running'" class="secondary" @click="r.state = 'stopped'">
      {{ t('取消任务|Cancel task') }}
    </button>
    <button v-else class="anx-btn primary" @click="start(r.title, r.kind, r.repo, 'Local', 0)">
      {{ t('使用本地模型模拟重试|Retry with Local') }}
    </button>
  </section>
  <div v-else class="split details">
    <div class="stack">
      <section class="panel box stack">
        <div class="row">
          <span class="ico purple"><Glyph name="spark" /></span>
          <h2>{{ t('分析结论|Findings') }}</h2>
          <small v-if="level" class="count">{{ level }}</small>
        </div>
        <p>{{ t(r.detail) }}</p>
        <template v-if="r.kind === 'PR'"
          ><b>{{ t('合入建议|Recommendation') }}</b>
          <p>
            {{
              r.risk
                ? t('暂缓合入，优先核对旧版行为。|Hold until regression checks pass.')
                : t('建议补充回归用例后人工审批。|Human review after regression tests.')
            }}
            {{ t('未运行测试，未发起审批。|No tests run or approvals sent.') }}
          </p></template
        >
        <button class="option" v-if="r.path" :aria-expanded="show" @click="show = !show">
          <Glyph name="code" />{{ r.path }}<Glyph class="end" :name="show ? 'down' : 'right'" />
        </button>
        <pre
          v-if="r.path && show"
        ><code v-for="(line,i) in evidence[r.id]?.split('\n')" :key="i" :class="{added:line.startsWith('+'),removed:line.startsWith('-')}"><span>{{i+8}}</span>{{line}}</code></pre>
        <template v-if="r.id === 128"
          ><b>{{ t('反证与缺口|Counterevidence') }}</b>
          <p>
            {{
              t(
                '库存订阅可能已经执行补偿。缺少事件投递记录，不能确认漏调。|A subscriber may already compensate. Delivery logs are missing.',
              )
            }}
          </p></template
        >
        <b>{{ t('下一步验证|Next steps') }}</b>
        <p>
          {{
            r.id === 128
              ? t(
                  '分别复现手动取消、超时取消和重复通知。每笔已占库存应只释放一次。|Test manual, timed and repeated cancellations. Release each reservation exactly once.',
                )
              : t(
                  '对照原始描述核实版本与边界条件，记录复现结果。|Check the version, boundary cases and reproduction steps.',
                )
          }}
        </p>
      </section>
      <section class="panel box stack">
        <h2>{{ t('回复预览|Reply preview') }}</h2>
        <p>
          {{
            t(
              '已收到反馈。我们还需要核实相关场景，请补充使用版本和复现步骤。|Thanks for the report. Please share your version and steps to reproduce.',
            )
          }}
        </p>
        <small>{{ t('观察模式 · 不会向平台发送消息|Observation · No message will be sent') }}</small>
      </section>
    </div>
    <div class="stack">
      <section class="panel box stack">
        <h2>{{ t('人工反馈|Feedback') }}</h2>
        <div class="choices">
          <button
            v-for="o in ['准确|Correct', '部分正确|Partial', '有误|Incorrect']"
            :key="o"
            :aria-pressed="rating === o"
            @click="rating = o"
          >
            {{ t(o) }}
          </button>
        </div>
        <textarea
          class="anx-textarea"
          v-model="reason"
          maxlength="300"
          :placeholder="t('补充依据或纠正内容（可选）|Optional correction')"
        ></textarea>
        <button
          class="anx-btn primary"
          :disabled="!rating || (r.feedback === rating && r.note === reason)"
          @click="feedback"
        >
          {{ r.feedback ? t('更新反馈|Update') : t('提交反馈|Submit feedback') }}
        </button>
        <small>{{
          t('仅影响模拟任务，不自动确认根因。|Demo only. This does not confirm root cause.')
        }}</small>
      </section>
      <section class="panel box stack">
        <h2>{{ t('任务交接|Handoff') }}</h2>
        <p>{{ r.model || 'Local' }} · ¥{{ (r.cost || 0).toFixed(2) }}</p>
        <button
          class="secondary"
          @click="() => { download(r); confirmed = true }"
        >
          <Glyph name="download" />{{ t('导出 Markdown 草稿|Export Markdown') }}
        </button>
        <small v-if="confirmed">{{ t('已请求浏览器保存文件|Download requested') }}</small>
      </section>
    </div>
  </div>
</template>
