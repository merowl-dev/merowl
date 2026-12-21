import { test, expect } from 'vitest'
import { similarIssues } from './src/related-issues'
test('相似 Issue 忽略前缀、自身和无关标题，保留历史问题', () => {
  const a = { number: 2, title: '[联调] 订单支付超时', labels: ['bug'] }
  const b = { ...a, number: 1, title: '订单支付超时异常', state: 'closed' }
  expect(
    similarIssues(a, [a, b, { ...a, number: 3, title: '[联调] 网页空白' }]).map((x) => x.other.number),
  ).toEqual([1])
})
