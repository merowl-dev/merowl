import { test, expect } from 'vitest'
import { needsRefinement } from './src/investigate'
import { branchFacts } from '@merowl/analysis'
import { windows, enclosingFunction } from './src/review-flow'
test('独立追加条件与最终判空，提前退出和中途清空不能套用', async () => {
  const sample = `function check(x,y){
 const errors:string[]=[]
 if(x)errors.push("x")
 if(y)errors.push("y")
 const ok=!errors.length
 return ok
}`
  expect(await branchFacts('demo.ts', sample, 10)).toEqual({
    branches: [12, 13],
    line: 14,
    decision: 'ok',
    name: 'errors',
  })
  for (const mutation of ['errors.pop()', 'if(x)return false', 'errors.length=0']) {
    expect(
      await branchFacts('demo.ts', sample.replace('const ok', mutation + '\n const ok'), 10),
    ).toBeUndefined()
  }
})
test('长函数包含入口、出口和检索命中，分段不越界', () => {
  const lines = Array.from({ length: 300 }, (_, i) => (i === 122 ? 'if(blocked)return false' : 'other'))
  const parts = windows(lines, 12, 280, 'blocked')
  for (const n of [12, 123, 280]) expect(parts.some((x) => x.line <= n && x.endLine >= n)).toBe(true)
  expect(parts.every((x) => x.line >= 12 && x.endLine <= 280)).toBe(true)
  expect(parts.length).toBeLessThanOrEqual(4)
})

test('完整函数内的局部函数不能抢占目标，局部窗口按重叠行数定位', () => {
  const top = { name: 'outer', kind: 'function', line: 24, endLine: 68 }
  const inner = { name: 'inner', kind: 'function', line: 44, endLine: 50 }
  expect(enclosingFunction([inner, top], 24, 68)).toEqual(top)
  expect(enclosingFunction([inner, top], 45, 47)).toEqual(inner)
  expect(enclosingFunction([inner, top], 21, 30)).toEqual(top)
})

test('仅授权的初筛缺失完整函数时补查一次', () => {
  expect(needsRefinement('plan', true, 0, true)).toBe(true)
  expect(needsRefinement('plan', false, 0, true)).toBe(false)
  expect(needsRefinement('refine', true, 0, true)).toBe(false)
  expect(needsRefinement('plan', true, 1, true)).toBe(false)
  expect(needsRefinement('plan', true, 0, false)).toBe(false)
})
