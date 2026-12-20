import { describe, expect, it } from 'vitest'
import { matches, quote, samples } from './src/prototype/model'

describe('Merowl 原型数据', () => {
  it('按编号、仓库和中英文标题检索', () => {
    expect(matches(samples, '#128').map((row) => row.id)).toEqual([128])
    expect(matches(samples, '库存')[0]?.id).toBe(128)
    expect(matches(samples, 'STOCK')[0]?.id).toBe(128)
    expect(matches(samples, 'shop-core').length).toBe(3)
    expect(matches(samples, 'missing-repository')).toEqual([])
  })
  it('本地模式免费，深入分析和高价模型提高模拟估算', () => {
    const local = quote('demo', 'Local', true)
    const lite = quote('demo', 'Lite', false)
    const pro = quote('demo', 'Pro', false)
    expect(local.cost).toBe(0)
    expect(pro.cost).toBeGreaterThan(lite.cost)
    expect(quote('demo', 'Pro', true).tokens).toBe(pro.tokens * 3)
  })
  it('单个预设案例在各列表中使用同一 ID', () => {
    expect(new Set(samples.map((row) => row.id)).size).toBe(samples.length)
  })
})
