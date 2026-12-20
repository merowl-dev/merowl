import { test, expect } from 'vitest'
import { manifest, scanLocal } from './src/local-git'
import { gitRef, mountKey } from '@merowl/contracts'
test('目录、危险引用和命令选项均不可用作挂载与版本', async () => {
  for (const bad of ['../secret', 'C:/data', '-x', '/tmp', 'x\\repo', './.git'])
    expect(mountKey.safeParse(bad).success).toBe(false)
  for (const bad of ['..', '--help', 'a b', 'x:HEAD', '@{1}', 'a//b'])
    expect(gitRef.safeParse(bad).success).toBe(false)
  expect(await scanLocal('relative', 'demo', 'HEAD')).toEqual({ failure: 'SOURCE_DENIED' })
})
test('仅保留普通文件路径，不跟随链接、密钥及依赖', () => {
  const oid = '1'.repeat(40)
  const files = ['src/入口.ts', 'node_modules/test', 'token.key', '.env.local', 'foo/.git/config'].map(
    (x) => '100644 blob ' + oid + '\t' + x,
  )
  files.push('120000 blob ' + oid + '\talias', '160000 commit ' + oid + '\tlib')
  expect(manifest(files.join('\0'))).toEqual([{ path: 'src/入口.ts', oid }])
})
