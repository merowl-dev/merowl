import { test, expect } from 'vitest'
import { triage, investigationSystem } from './src/issue-center'
test('安全问题覆盖模型建议，不生成公开回复与标签', () => {
  const result = triage('发现凭证泄露', { kind: 'feature', priority: 'P0', reply: '请公开复现详情' }, 2)
  expect(result).toMatchObject({ kind: 'security', labels: [], reply: '' })
})
test('非法分类回退、证据不足和风险文本不会直接形成肯定回复', () => {
  expect(triage('功能异常', { kind: 'untrusted', priority: 'bad' }, 0)).toMatchObject({
    kind: 'bug',
    priority: 'P2',
    labels: ['bug'],
    source: 'rules',
  })
  expect(triage('需要文档', { kind: 'docs', reply: '已修复，请检查' }, 2).reply).not.toContain('已修复')
  expect(triage('feature', { kind: 'feature', reply: '完成修复请查看此处' }, 0).reply).toContain(
    '没有足够证据',
  )
  expect(investigationSystem('规则', null, true)).toContain('priority')
  expect(investigationSystem('规则', null, false)).toBe('规则')
})

import { report } from './src/analysis'
import { evidence } from './src/inference'
test('Issue 需要可回查的完整函数、逐字判断和反证，截断或错误引用降级', () => {
  const proof = evidence([
    {
      fileId: 'f',
      path: 'demo.ts',
      oid: 'blob',
      line: 1,
      endLine: 3,
      excerpt: 'function allowed(){\nreturn !blocked\n}',
    },
  ])
  const result = {
    summary: '已核对',
    hypothesis: '被阻止时返回 false',
    support: ['E1'],
    quote: 'return !blocked',
    steps: ['核对'],
    tests: ['比较两值'],
    counter: '未被阻止时返回 true',
  }
  const check = (data: object, ids = ['E1']) => report(JSON.stringify(data), proof, '规则咨询', new Set(ids))
  expect(check(result).level).toBe(2)
  expect(check(result).anchor).toEqual({ id: 'E1', line: 2, quote: 'return !blocked' })
  expect(triage('规则咨询，建议补充测试', {}, 2).kind).toBe('question')
  expect(check(result, []).level).toBe(0)
  expect(check({ ...result, quote: 'fabricated' }).level).toBe(0)
  expect(check({ ...result, counter: '' }).level).toBe(0)
  expect(check({ ...result, support: ['E9'] }).level).toBe(0)
})

test('规则咨询使用同一预期，不能把相反的修改建议当成验收结果', () => {
  const proof = evidence([
    {
      fileId: 'f',
      path: 'demo.ts',
      oid: 'blob',
      line: 1,
      endLine: 1,
      excerpt: 'function allowed(){return !blocked}',
    },
  ])
  const raw = {
    kind: 'question',
    summary: 'blocked 为真时 allowed=false',
    hypothesis: '返回反值',
    support: ['E1'],
    quote: 'return !blocked',
    counter: 'blocked 为假时通过',
    steps: ['删除判断'],
    tests: ['blocked 为真时 allowed=true'],
    acceptance: ['allowed=true'],
  }
  const run = (reply: string) => report(JSON.stringify({ ...raw, reply }), proof, '规则咨询', new Set(['E1']))
  const ok = run('已核对，阻止时 allowed=false')
  expect(ok.tests[0]).toContain(raw.summary)
  expect(ok.acceptance).toEqual([raw.summary])
  expect(ok.steps.join('')).not.toContain('删除')
  expect(run('阻止时 allowed=true').level).toBe(0)
})
