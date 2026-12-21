import { expect, test } from 'vitest'
import { conflicts, rankKnowledge, type Rule } from './src/ranking'
const entry = (id: string, body: string): Rule => ({
  id,
  body,
  kind: 'business',
  version: 1,
  path: null,
  fileId: null,
  line: null,
})
const a = {
  ...entry('a', '超时必须释放库存'),
  path: 'src/order.ts',
  fileId: 'file',
  line: 2,
  symbols: ['cancelOrder'],
}
const b = entry('b', '超时不得释放库存。')
test('倒数排名融合词项、路径、符号和跨语言概念，相同输入稳定', () => {
  const matched = rankKnowledge([a, b], 'cancelOrder 库存 order')
  expect(matched[0]?.channels).toEqual(['关键词', '文件', '符号', '概念向量'])
  expect(matched[0]).not.toHaveProperty('symbols')
  expect(rankKnowledge([b, a], 'cancelOrder 库存 order')).toEqual(matched)
  expect(rankKnowledge([a], 'inventory release')[0]?.channels).toEqual(['概念向量'])
  expect(rankKnowledge([a], 'xyz')).toEqual([])
  expect(rankKnowledge([a], 'xyz', 'file')[0]?.channels).toEqual(['文件'])
})
test('只有当前版本的裁决会排除冲突，修订后重新核对', () => {
  const list = conflicts([b, a], [])
  expect(list).toHaveLength(1)
  expect(conflicts([a, b], list)).toEqual([])
  expect(conflicts([a, { ...b, version: 2 }], list)).toHaveLength(1)
  expect(conflicts([a, entry('c', '未支付不得释放库存')], [])).toEqual([])
  expect(conflicts([entry('a', '最多重试3次'), entry('b', '最多重试 5 次')], [])).toHaveLength(1)
  expect(conflicts([entry('a', '一小时内重试3次'), entry('b', '一天内重试5次')], [])).toHaveLength(0)
})
test('冲突链上任一未决组合均需阻断', () => {
  const c = entry('c', '超时应当释放库存')
  const pairs = conflicts([a, b, c], [])
  expect(pairs).toHaveLength(2)
  expect(conflicts([a, b, c], pairs.slice(0, 1))).toHaveLength(1)
})

test('已确认纠正优先于相关普通条目，但无关问题不召回', () => {
  const corrected = { ...entry('z', '库存释放'), corrected: true }
  const results = rankKnowledge([a, corrected], '订单超时库存释放')
  expect(results[0]?.id).toBe('z')
  expect(results[0]?.channels).toContain('已确认纠正')
  expect(rankKnowledge([corrected], 'unrelated')).toEqual([])
})
