import { expect, test } from 'vitest'
import { directory, sourceLines, parseHash, locationHash, tokens } from './src/code-view'
import type { CodeFile } from '@merowl/contracts'
const paths = ['src/app/cart.ts', 'src/main.ts', 'README.md']
const files: CodeFile[] = paths.map((path) => ({
  path,
  oid: 'sha',
  fileId: path,
  status: 'text',
  language: 'text',
}))
test('目录折叠不影响同级文件，原始清单保持只读', () => {
  expect(directory(files, new Set(['src/app'])).map((n) => n.path)).toEqual([
    'README.md',
    'src',
    'src/app',
    'src/main.ts',
  ])
  expect(files.map((f) => f.path)).toEqual(paths)
})
test('行号适配 CRLF 与末尾换行，源码按文本显示', () => {
  const src = '<img src="demo"> // 注释'
  expect(sourceLines('中文\r\n\r\n' + src + '\n')).toEqual(['中文', '', src])
  expect(
    tokens(src, 'typescript')
      .map((x) => x.value)
      .join(''),
  ).toBe(src)
})
test('引用深链接包含快照与有序行号', () => {
  const id = '10000000-0000-4000-8000-000000000001'
  expect(parseHash(locationHash(id, id, id, 2, 4))).toEqual({
    repo: id,
    snapshot: id,
    file: id,
    line: 2,
    end: 4,
  })
  expect(parseHash(locationHash(id, id, id, 4, 2))).toBeUndefined()
})
