import { test, expect } from 'vitest'
import { knowledgeAnswer, knowledgePrompt, candidates, evidence } from './src'
const rules = [
  { kind: 'business', version: 3, body: '超时应释放库存', line: null, path: null, id: 'internal' },
]
const files = evidence([
  { fileId: 'file', line: 1, endLine: 1, path: 'a.ts', excerpt: 'release()', oid: 'a' },
])
test('知识与代码引用独立校验，不发送库内标识', () => {
  const message = knowledgePrompt('超时', files, rules)
  expect(message).not.toContain('internal')
  expect(message).toContain('K1')
  const answer = knowledgeAnswer('按 [K1] 核查 [E1] [K2] [E8]', files, rules)
  expect(answer.citations).toEqual(['E1', 'K1'])
  expect(answer.answer).not.toContain('[K2]')
  expect(knowledgeAnswer('不确定', [], rules).answer).toContain('缺少可核验')
})
test('候选必须绑定本次证据，过滤错误类型、重复及异常输出', () => {
  const valid = { source: 'E1', kind: 'business', body: '超时应释放库存' }
  expect(
    candidates(
      JSON.stringify({
        items: [
          valid,
          valid,
          { ...valid, body: '另一条规则', source: 'E2' },
          { ...valid, body: '伪类型规则', kind: 'shell' },
        ],
      }),
      files,
    ),
  ).toEqual([valid])
  expect(candidates('{', files)).toEqual([])
  expect(candidates(JSON.stringify({ items: [valid] }), [])).toEqual([])
})
test('无括号编号同样核对，文档与实现显式区分', () => {
  const answer = knowledgeAnswer('要求K1，实现 E1。错误 K8 和 E99；保留 TYPE1', files, rules)
  expect(answer.citations).toEqual(['E1', 'K1'])
  expect(answer.answer).toBe('要求[K1]，实现 [E1]。错误 [无效引用] 和 [无效引用]；保留 TYPE1')
  const prompt = knowledgePrompt(
    '对照',
    files.map((e) => ({ ...e, path: 'README.md' })),
    rules,
  )
  expect(prompt).toContain('document')
  expect(knowledgePrompt('对照', files, rules)).toContain('code')
})
test('仅接受完整 JSON 或完整围栏，不放宽候选来源校验', () => {
  const item = { kind: 'module', body: '库存模块负责回补库存', source: 'E1' }
  const raw = JSON.stringify({ items: [item, { ...item, body: '不可信的来源', source: 'E9' }] })
  const wrapped = '```json\n' + raw + '\n```'
  expect(candidates(wrapped, files)).toEqual([item])
  expect(candidates('说明' + wrapped, files)).toEqual([])
  expect(candidates(wrapped + '\n多余文本', files)).toEqual([])
  expect(candidates('```html\n' + raw + '\n```', files)).toEqual([])
})
