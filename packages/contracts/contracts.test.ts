import { test, expect } from 'vitest'
import { setup, login, password, paging } from './src'
import { randomUUID } from 'node:crypto'
test('初始化排除角色注入与空白空间', () => {
  const payload = { login: 'member', password: randomUUID(), workspaceName: 'Example' }
  expect(setup.safeParse(payload).success).toBe(true)
  for (const extra of [
    { role: 'owner' },
    { workspaceName: '   ' },
    { password: 'short' },
    { password: '1'.repeat(20) },
  ]) {
    expect(setup.safeParse({ ...payload, ...extra }).success).toBe(false)
  }
})
test('用户名和邮箱不混用，拒绝超范围分页', () => {
  expect(
    login.safeParse({ kind: 'login', identifier: 'demo@example.org', password: randomUUID() }).success,
  ).toBe(false)
  expect(password.safeParse({ currentPassword: randomUUID(), newPassword: randomUUID() }).success).toBe(true)
  expect(paging.safeParse({ limit: 101 }).success).toBe(false)
})
