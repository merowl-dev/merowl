import { test, expect } from 'vitest'
import { sections } from './src/sections'
test('文档按标题和空行分段，保留行号和长行中的完整字符', () => {
  const long = 'a'.repeat(299) + '🦉'
  const result = sections('# 文档\r\n内容\r\n\r\n## 要求\n' + long)
  expect(result.map((x) => x.line)).toEqual([1, 4, 5, 5])
  expect(
    result
      .slice(2)
      .map((x) => x.body)
      .join(''),
  ).toEqual(long)
  expect(sections('  \n')).toEqual([])
})
