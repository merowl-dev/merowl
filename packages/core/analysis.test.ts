import { expect, test } from 'vitest'
import { analysisPrompt, readPlan, report, phaseQuote, evidence, totalLimit, verified } from './src'
const rows = evidence([{ fileId: 'a', oid: 'hash', path: 'foo.ts', line: 1, endLine: 1, excerpt: 'value()' }])
test('限定排查工具，不支持的命令只作为文本检索', () => {
  expect(readPlan('{"tool":"shell","query":"untrusted"}', '').tool).toBe('text')
  expect(readPlan('invalid', 'fallback').query).toBe('fallback')
})
test('无依据、伪造引用和无效返回不能升级定位结论', () => {
  for (const raw of ['invalid', '{"support":["E9"],"hypothesis":"已确认","steps":["更改"]}']) {
    const r = report(raw, rows)
    expect(r.level).toBe(0)
    expect(r.support).toEqual([])
    expect(r.missing.length).toBeGreaterThan(0)
    expect(r.steps).not.toContain('更改')
  }
  expect(verified(rows)).toBe(true)
  expect(verified([{ ...rows[0]!, excerpt: 'changed' }])).toBe(false)
})
test('模型无法指定 L4，已核实编号才允许进入报告', () => {
  const r = report('{"level":4,"support":["E1","E9"],"hypothesis":"race","summary":"see [E9]"}', rows)
  expect(r.level).toBe(2)
  expect(r.support).toEqual(['E1'])
  expect(r.summary).toContain('无效引用')
})
test('两轮预算使用定点上界，拒绝超长请求', () => {
  const rates = { input: '1', output: '1' }
  const first = phaseQuote('plan', 'issue', rows, rates)
  expect(Number(totalLimit(first.reserved, rates))).toBeGreaterThan(Number(first.reserved))
  expect(() => phaseQuote('report', 'a'.repeat(8000), rows, rates)).toThrow('CONTEXT_LIMIT')
})
test('知识按实际文本计费，两轮保留版本且不向模型附带内部标识', () => {
  const k = {
    id: 'private-id',
    kind: 'business',
    body: '超时必须释放库存',
    version: 2,
    path: null,
    line: null,
  }
  const rates = { input: '1', output: '1' }
  for (const phase of ['plan', 'report'] as const) {
    const plain = phaseQuote(phase, 'issue', rows, rates)
    const q = phaseQuote(phase, 'issue', rows, rates, undefined, [k])
    expect(q.ceiling).toBeGreaterThan(plain.ceiling)
    expect(Number(q.reserved)).toBeGreaterThan(Number(plain.reserved))
  }
  const sent = analysisPrompt('issue', rows, undefined, [k])
  expect(sent).toContain(k.body)
  expect(sent).not.toContain(k.id)
  expect(analysisPrompt('issue', rows)).not.toContain('knowledge')
})
