import { branchFacts, literalDecision } from '../packages/analysis/dist/index.js'
import {
  report,
  evidence,
  analysisPrompt,
  investigationSystem,
  instructions,
  outputLimit,
  triage,
} from '../packages/core/dist/index.js'
import { gateway, approved } from '../packages/ai/dist/index.js'
import { readFileSync, existsSync } from 'node:fs'
import { delimiter, dirname, isAbsolute, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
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
const argv = process.argv.slice(2)
const live = argv.includes('--live')
const caseArgs = []
for (let i = 0; i < argv.length; i++) {
  const arg = argv[i]
  if (arg === '--cases') {
    const value = argv[++i]
    if (!value) throw Error('--cases 需要数据集路径')
    caseArgs.push(value)
  } else if (arg.startsWith('--cases=')) caseArgs.push(arg.slice('--cases='.length))
}
if (process.env.MEROWL_EVAL_CASES)
  caseArgs.push(
    ...process.env.MEROWL_EVAL_CASES.split(delimiter)
      .map((value) => value.trim())
      .filter(Boolean),
  )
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
function datasetFiles() {
  const defaults = [resolve(root, 'tools/fixtures/issue-eval/pilot.json')]
  return [...new Set([...defaults, ...caseArgs.map((value) => resolve(process.cwd(), value))])]
}
const kinds = ['bug', 'feature', 'question', 'docs', 'security', 'other']
const priorities = ['P0', 'P1', 'P2', 'P3']
const lineBreak = (value) => value.replaceAll('\r\n', '\n').split('\n')
function requireText(value, label, max = 8000) {
  if (typeof value !== 'string' || !value.trim() || value.length > max)
    throw Error('真实 Issue 样例字段无效: ' + label)
  return value
}
const seenIds = new Set()
function validateDataset(file) {
  if (!existsSync(file)) throw Error('找不到评估数据集: ' + file)
  let data
  try {
    data = JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    throw Error('评估数据集不是有效 JSON: ' + file)
  }
  if (!data || typeof data !== 'object' || Array.isArray(data) || data.schema !== 1)
    throw Error('不支持的评估数据集版本: ' + file)
  if (!Array.isArray(data.cases) || !data.cases.length) throw Error('评估数据集缺少样例: ' + file)
  return data.cases.map((raw, index) => {
    const at = file + '#' + (index + 1)
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw Error(at + ' 格式无效')
    const id = requireText(raw.id, at + ' id', 64)
    if (!/^[a-z0-9][a-z0-9-]{1,63}$/.test(id)) throw Error(at + ' id 只能使用小写字母、数字和连字符')
    if (seenIds.has(id)) throw Error(at + ' 重复 id: ' + id)
    seenIds.add(id)
    const title = requireText(raw.title, at + ' title', 400)
    const body = requireText(raw.body, at + ' body', 6000)
    if (raw.issueUrl !== undefined && !/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/issues\/\d+$/.test(raw.issueUrl))
      throw Error(at + ' issueUrl 无效')
    if (!raw.expected || typeof raw.expected !== 'object' || Array.isArray(raw.expected))
      throw Error(at + ' 缺少 expected')
    const { triage: expectedTriage, branch: expectedBranch } = raw.expected
    if (!expectedTriage && !expectedBranch) throw Error(at + ' 至少需要 triage 或 branch 预期')
    if (expectedTriage) {
      if (
        !expectedTriage ||
        typeof expectedTriage !== 'object' ||
        !kinds.includes(expectedTriage.kind) ||
        !priorities.includes(expectedTriage.priority) ||
        !Array.isArray(expectedTriage.labels) ||
        !expectedTriage.labels.every((label) => typeof label === 'string' && label)
      )
        throw Error(at + ' triage 预期无效')
    }
    let filePath
    let content
    let startLine = 1
    if (raw.excerpt !== undefined) {
      content = requireText(raw.excerpt, at + ' excerpt', 4000)
      if (raw.startLine !== undefined && (!Number.isInteger(raw.startLine) || raw.startLine < 1))
        throw Error(at + ' startLine 无效')
      startLine = raw.startLine ?? 1
      filePath = requireText(raw.file, at + ' file', 200)
    } else if (raw.file !== undefined) {
      filePath = requireText(raw.file, at + ' file', 200)
      if (isAbsolute(filePath) || relative(root, resolve(root, filePath)).startsWith('..'))
        throw Error(at + ' file 必须是仓库内相对路径')
      const full = resolve(root, filePath)
      if (!existsSync(full)) throw Error(at + ' 找不到文件: ' + filePath)
      content = readFileSync(full, 'utf8')
    } else if (expectedBranch) {
      throw Error(at + ' branch 预期需要 file 或 excerpt')
    }
    if (expectedBranch) {
      if (
        !expectedBranch ||
        typeof expectedBranch !== 'object' ||
        typeof expectedBranch.decision !== 'string' ||
        typeof expectedBranch.line !== 'string' ||
        !Array.isArray(expectedBranch.branches) ||
        !expectedBranch.branches.every((marker) => typeof marker === 'string' && marker)
      )
        throw Error(at + ' branch 预期无效')
    }
    return { id, title, body, expected: raw.expected, file: filePath, content, startLine }
  })
}
function markerLine(lines, marker, startLine) {
  const hits = []
  lines.forEach((line, index) => {
    if (line.includes(marker)) hits.push(startLine + index)
  })
  return hits.length === 1 ? hits[0] : undefined
}
for (const file of datasetFiles()) {
  for (const item of validateDataset(file)) {
    if (item.expected.triage) {
      const result = triage(item.title + '\n' + item.body, {}, 0)
      const expected = item.expected.triage
      score(
        '真实 Issue',
        item.id + ' 分类',
        result.kind === expected.kind &&
          result.priority === expected.priority &&
          JSON.stringify(result.labels) === JSON.stringify(expected.labels) &&
          result.source === 'rules' &&
          result.reply.length > 0,
      )
    }
    if (item.expected.branch) {
      const lines = lineBreak(item.content)
      const fact = await branchFacts(item.file, item.content, item.startLine)
      const expected = item.expected.branch
      const decisionLine = markerLine(lines, expected.line, item.startLine)
      const branchLines = expected.branches.map((marker) => markerLine(lines, marker, item.startLine))
      score(
        '真实 Issue',
        item.id + ' 代码事实',
        !!fact &&
          fact.decision === expected.decision &&
          decisionLine !== undefined &&
          fact.line === decisionLine &&
          branchLines.every((line) => line !== undefined && fact.branches.includes(line)),
      )
    }
  }
}
console.log(JSON.stringify(groups, null, 2))
