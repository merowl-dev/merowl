import { test, expect } from 'vitest'
import { Limiter, opaqueToken, digest, permissions, passwordHash, passwordMatches } from './src'
test('角色不能越过默认权限', () => {
  expect(permissions('viewer')).not.toContain('analysis.run')
  expect(permissions('owner')).toContain('workspace.transfer')
  expect(permissions('admin')).not.toContain('workspace.delete')
  expect(permissions('unknown')).toEqual([])
})
test('失败限速按标识隔离并可到期', () => {
  const limits = new Limiter(1000)
  expect(limits.take('a', 1, 10)).toBe(0)
  expect(limits.take('a', 1, 11)).toBe(1)
  expect(limits.take('b', 1, 11)).toBe(0)
  expect(limits.take('a', 1, 1010)).toBe(0)
})
test('口令使用 Argon2id，摘要不包含明文', async () => {
  const raw = opaqueToken(),
    stored = await passwordHash(raw)
  expect(stored).toMatch(/^\$argon2id\$/)
  expect(stored).not.toContain(raw)
  expect(digest(raw)).not.toEqual(raw)
  expect(await passwordMatches(stored, raw)).toBe(true)
  expect(await passwordMatches(stored, opaqueToken())).toBe(false)
})
