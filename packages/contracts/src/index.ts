import { z } from 'zod'
export const loginName = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9][A-Za-z0-9_-]{2,39}$/)
const email = z.string().trim().max(254).email()
const secret = z
  .string()
  .transform((s) => s.normalize('NFC'))
  .refine((s) => Array.from(s).length >= 1 && Array.from(s).length <= 128)
const newPassword = secret.refine(
  (s) =>
    Array.from(s).length >= 15 &&
    !/^(.)\1+$/u.test(s) &&
    !['password123456789', '123456789012345', 'qwertyuiopasdfgh'].includes(s.toLowerCase()),
)
export const setup = z.strictObject({
  login: loginName,
  password: newPassword,
  email: email.optional(),
  workspaceName: z.string().trim().min(1).max(80),
})
export const login = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('login'), identifier: loginName, password: secret }),
  z.strictObject({ kind: z.literal('email'), identifier: email, password: secret }),
])
export const reauth = z.strictObject({ currentPassword: secret })
export const password = reauth.extend({ newPassword })
export const paging = z.strictObject({
  limit: z.coerce.number().int().min(1).max(100).default(20),
  cursor: z.string().min(1).max(2048).optional(),
})
export const workspacePath = z.strictObject({ workspaceId: z.string().uuid() })
export type Session = { userId: string; login: string; systemAdmin: boolean; expiresAt: string }
export type Workspace = {
  id: string
  name: string
  role: 'owner' | 'admin' | 'maintainer' | 'developer' | 'viewer'
}
export type Diagnostic = { name: string; status: 'ok' | 'unknown' | 'unconfigured' | 'unavailable' }
export type Problem = {
  code: string
  status: number
  requestId: string
  title: string
  errors?: { field: string; reason: string }[]
}
export * from './repositories'

export * from './code'

export * from './intelligence'

export * from './analysis'
export * from './knowledge'
export * from './intake'
export * from './policy'
export * from './bots'
export * from './github-sync'
export * from './issue-center'
export * from './pr-review'
