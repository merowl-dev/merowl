import { expect, test } from 'vitest'
import { parseDocument } from './src/import-document'
import { batchInput, batchReview, materialInput } from '@merowl/contracts'
const id = '12345678-1234-4321-8123-123456789abc'
test('文本预览保留行号，拒绝二进制、超长和不可识别资料', async () => {
  expect(await parseDocument(new File(['  a\r\n正文\r\n'], 'rules.md'))).toBe('a\n正文')
  for (const file of [
    new File(['1234'], 'demo.exe'),
    new File(['a'.repeat(40001)], 'demo.txt'),
    new File(['x\0text'], 'x.txt'),
    new File(['damaged'], 'bad.docx'),
  ]) {
    await expect(parseDocument(file)).rejects.toThrow()
  }
  expect(materialInput.safeParse({ name: '../file.txt', content: 'safe text' }).success).toBe(false)
})
test('批次拒绝超限、重复来源行与无效候选编号', () => {
  const item = { id, line: 1, material: false }
  expect(batchInput.safeParse({ modelId: id, items: [item] }).success).toBe(true)
  expect(batchInput.safeParse({ modelId: id, items: [item, item] }).success).toBe(false)
  expect(
    batchInput.safeParse({
      modelId: id,
      items: Array.from({ length: 33 }, (_, i) => ({ ...item, line: i + 1 })),
    }).success,
  ).toBe(false)
  expect(
    batchReview.safeParse({ accept: true, items: [{ id, index: 4, body: '知识候选', kind: 'business' }] })
      .success,
  ).toBe(false)
})
