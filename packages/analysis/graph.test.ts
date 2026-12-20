import { test, expect } from 'vitest'
import { moduleGraph } from './src/graph'
const item = (name: string, kind: string) => ({
  name,
  kind,
  startByte: 0,
  endByte: 1,
  line: 1,
  endLine: 1,
  owner: '',
})
test('导入与调用候选分开；多个同名实现不能猜测，跨语言不误连', () => {
  const file = (path: string, language: string, symbols: ReturnType<typeof item>[]) => ({
    path,
    language,
    symbols,
  })
  const graph = moduleGraph([
    file('src/order.ts', 'typescript', [
      item('../lib/stock', 'import'),
      item('hold', 'call'),
      item('save', 'call'),
      item('check', 'call'),
    ]),
    file('lib/stock.ts', 'typescript', [item('hold', 'function')]),
    file('b.ts', 'typescript', [item('save', 'function')]),
    file('c.ts', 'typescript', [item('save', 'function')]),
    file('cart.py', 'python', [item('check', 'function')]),
  ])
  expect(graph.edges.map((e) => e.reason)).toEqual(['path', 'import', 'ambiguous', 'unknown'])
  expect(graph.edges[1]?.target?.path).toBe('lib/stock.ts')
  expect(graph.modules).toHaveLength(3)
})
