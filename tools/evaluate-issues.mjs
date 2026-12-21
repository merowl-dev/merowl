import { branchFacts, literalDecision } from '../packages/analysis/dist/index.js'
import {
  report,
  evidence,
  analysisPrompt,
  investigationSystem,
  instructions,
  outputLimit,
} from '../packages/core/dist/index.js'
import { gateway, approved } from '../packages/ai/dist/index.js'
import { readFileSync } from 'node:fs'
const cases = [
  [
    'java',
    'boolean evaluate(boolean x,boolean y){',
    'List<String> errors = new ArrayList<>();',
    'if(x) errors.add("x");',
    'if(y){errors.add("y");}',
    'boolean ok=errors.isEmpty();',
    'return ok;\n}',
    'errors.clear();',
  ],
  [
    'kt',
    'fun evaluate(x:Boolean,y:Boolean):Boolean {',
    'val errors=mutableListOf<String>()',
    'if(x) errors.add("x")',
    'if(y) errors.add("y")',
    'val ok=errors.isEmpty()',
    'return ok\n}',
    'errors.clear()',
  ],
  [
    'py',
    'def evaluate(x,y):',
    'errors=[]',
    'if x: errors.append("x")',
    'if y: errors.append("y")',
    'ok=not errors',
    'return ok',
    'errors.clear()',
  ],
  ...['js', 'ts'].map((ext) => [
    ext,
    'function evaluate(x,y){',
    'const errors=[]',
    'if(x)errors.push("x")',
    'if(y)errors.push("y")',
    'const ok=!errors.length',
    'return ok\n}',
    'errors.pop()',
  ]),
]
const groups = {}
function score(group, name, pass) {
  const row = (groups[group] ??= { passed: 0, total: 0 })
  row.total++
  if (pass) row.passed++
  else {
    console.error('未通过', group, name)
    process.exitCode = 1
  }
}
const live = process.argv.includes('--live')
const endpoint = process.env.MEROWL_EVAL_ENDPOINT
if (live && (!endpoint || !approved(endpoint).local || !process.env.MEROWL_EVAL_MODEL))
  throw Error('仅允许显式指定的回环模型')
for (const [ext, head, init, a, b, decision, end, reset] of cases) {
  const path = 'case.' + ext
  const source = (parts) =>
    [head, ...parts.map((s) => '    ' + s), end.includes('}') ? end : '    ' + end].join('\n')
  const code = source([init, a, b, decision])
  const fact = await branchFacts(path, code, 20)
  score('分支定位', ext, fact?.line === 24 && fact.decision === 'ok' && fact.branches.join(',') === '22,23')
  for (const [label, parts] of [
    ['清空', [init, a, b, reset, decision]],
    ['提前退出', [init, a, b, end.split('\n')[0], decision]],
    ['单分支', [init, a, decision]],
  ]) {
    score('拒绝误判', ext + label, !(await branchFacts(path, source(parts), 20)))
  }
  const proofs = evidence([
    { fileId: ext, path, oid: 'fixture', line: 20, endLine: ext === 'py' ? 25 : 26, excerpt: code },
  ])
  const question =
    '规则咨询：evaluate(true,false) 的 ok 是什么？summary 中用 ok=true 或 ok=false 表达，并提供关键条件原文。'
  const model = {
    summary: 'ok=false',
    support: ['E1'],
    hypothesis: '追加一条',
    quote: a,
    counter: '两者都假时通过',
    tests: ['输入对照'],
    steps: ['核对'],
    kind: 'question',
    priority: 'P3',
    reply: '已核查，结果是 ok=false',
  }
  const expected = literalDecision(code, 20, question, fact)
  score(
    '分支代入',
    ext,
    expected === 'ok=false' &&
      literalDecision(code, 20, 'evaluate(false,false)', fact) === 'ok=true' &&
      literalDecision(code, 20, 'evaluate(maybe,false)', fact) === undefined,
  )
  const contradiction = report(
    JSON.stringify({ ...model, summary: 'ok=true', reply: '输入得到 ok=true' }),
    proofs,
    question,
    new Set(['E1']),
    { id: 'E1', value: expected },
  )
  score(
    '拒绝错误布尔值',
    ext,
    contradiction.level === 0 && contradiction.warnings.some((w) => w.includes('实参')),
  )
  const review = (patch, full = true) =>
    report(JSON.stringify({ ...model, ...patch }), proofs, question, new Set(full ? ['E1'] : []))
  score('可回查', ext, review({}).anchor?.line === 22 && review({}).level === 2)
  for (const [name, patch, full] of [
    ['伪造引用', { quote: 'fabricated' }, true],
    ['截断', {}, false],
    ['缺反例', { counter: '' }, true],
    ['相反结论', { reply: 'ok=true' }, true],
  ]) {
    const r = review(patch, full)
    score('安全降级', ext + name, r.level === 0 && !r.anchor && !r.tests.length)
  }
  if (live) {
    const plan = fact
      ? {
          tool: 'symbol',
          query: 'evaluate',
          hypothesis: '独立复核，不预设结论。',
          check:
            '第 ' +
            fact.branches.join('、') +
            ' 行依次检查输入条件，满足时向 ' +
            fact.name +
            ' 追加一项。第 ' +
            fact.line +
            ' 行在列表为空时 ' +
            fact.decision +
            ' 为 true，否则为 false。按题中实参分别核对。',
        }
      : undefined
    const result = await gateway(endpoint).complete(
      process.env.MEROWL_EVAL_MODEL,
      investigationSystem(instructions.report, null, true) +
        ' 评估要求：summary 必须以 ok=true 或 ok=false 起始，按代码选择其中一个。',
      analysisPrompt(question, proofs, plan),
      outputLimit.report,
      true,
    )
    const r = report(result.text ?? '', proofs, question, new Set(['E1']))
    console.log(
      ext,
      JSON.stringify({
        summary: r.summary.slice(0, 100),
        level: r.level,
        warnings: r.warnings,
        kind: r.triage?.kind,
        expectedBoolean: /ok\s*=\s*false/i.test(r.summary),
      }),
    )
    const checked = report(result.text ?? '', proofs, question, new Set(['E1']), {
      id: 'E1',
      value: expected,
    })
    score('复核后无错误放行', ext, checked.level === 0 || /^ok\s*=\s*false\b/i.test(checked.summary))
    score('模型引用', ext, r.level >= 2)
    score('模型分类', ext, r.triage?.kind === 'question')
    score('模型布尔答案', ext, /^ok\s*=\s*false\b/i.test(r.summary))
    score('模型结果', ext, r.level >= 2 && /ok\s*=\s*false/i.test(r.summary) && r.triage.kind === 'question')
  }
}
const code = readFileSync('packages/core/src/bot-events.ts', 'utf8')
const facts = await branchFacts('bot-events.ts', code, 1)
score(
  'Issue #2',
  '检查条件收集与最终判定',
  facts?.decision === 'matched' &&
    facts.branches.includes(code.split('\n').findIndex((s) => s.includes('rules.excludeLabels.some')) + 1),
)
console.log(JSON.stringify(groups, null, 2))
