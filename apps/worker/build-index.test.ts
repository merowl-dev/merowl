import { test, expect, vi } from 'vitest'
import { buildIndex } from './src/build-index'
test('变更与删除分离，原路径改名可复用相同语言和对象', async () => {
  const prior = {
    paths: [
      { path: 'A.md', oid: 'a' },
      { path: 'gone', oid: 'b' },
    ],
    cache: [{ oid: 'a', language: 'text', status: 'text', size: 100 }],
  }
  const read = vi.fn()
  const result = await buildIndex([{ path: 'B.md', oid: 'a' }], prior, read, async () => true)
  expect(read).not.toHaveBeenCalled()
  expect(result.stats).toMatchObject({ added: 1, deleted: 2, reused: 1, computed: 0 })
})
test('大文件不读正文，二进制跳过，不允许越权读取', async () => {
  const read = vi
    .fn()
    .mockResolvedValueOnce(Buffer.from('262145\n2\n'))
    .mockResolvedValueOnce(Buffer.from('b blob 2\nx\0\n'))
  const files = [
    { oid: 'a', path: 'big.txt' },
    { oid: 'b', path: 'image.png' },
  ]
  const prior = { paths: [], cache: [] }
  expect((await buildIndex(files, prior, read, async () => true)).stats.skipped).toBe(2)
  expect(read).toHaveBeenLastCalledWith(['b'], false)
  await expect(buildIndex(files, prior, read, async () => false)).rejects.toThrow('SOURCE_DENIED')
  expect(read).toHaveBeenCalledTimes(2)
})
