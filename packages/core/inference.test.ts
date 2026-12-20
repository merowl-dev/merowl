import { expect, test } from 'vitest'
import { cost, evidence, citations, estimateTokens, prompt, keywords } from './src'
test('费用按每百万 Token 计算并向上取整', () => {
  expect(cost(10000, 1000, { input: '10.0000', output: '30' })).toBe('0.13000000')
  expect(cost(1, 0, { input: '0.0001', output: '0' })).toBe('0.00000001')
  expect(() => cost(-1, 1, { input: '0', output: '0' })).toThrow()
})
test('提示不携带数据库标识，未提供的证据编号不能使用', () => {
  const items = evidence([
    { fileId: 'internal', path: 'demo.ts', oid: 'abc', line: 2, endLine: 2, excerpt: '内容' },
  ])
  const input = prompt('total如何计算', items)
  expect(input).not.toContain('internal')
  expect(estimateTokens(input).ceiling).toBeGreaterThan(estimateTokens(input).estimate)
  expect(citations('[E1][E99][E1]', items)).toEqual({ answer: '[E1][无效引用][E1]', citations: ['E1'] })
  expect(keywords('计算 total')).toContain('total')
})
