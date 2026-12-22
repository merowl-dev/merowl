import { hash, verify, Algorithm } from '@node-rs/argon2'
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'

export const opaqueToken = () => randomBytes(32).toString('base64url')
export const digest = (value: string) => createHash('sha256').update(value).digest('hex')
export const matchesSecret = (a: string, b: string) =>
  timingSafeEqual(Buffer.from(digest(a)), Buffer.from(digest(b)))
export const passwordHash = (input: string) =>
  hash(input, { algorithm: Algorithm.Argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 })
export const passwordMatches = (hash: string, input: string) => verify(hash, input)
export function permissions(role: string) {
  const read = ['workspace.read', 'project.read', 'report.read']
  const work = [...read, 'analysis.run', 'report.feedback', 'knowledge.ask']
  const maintain = [
    ...work,
    'bot.configure',
    'knowledge.confirm',
    'report.confirm',
    'report.export',
    'action.approve',
  ]
  const admin = [
    ...maintain,
    'credential.manage',
    'budget.manage',
    'member.manage',
    'audit.read',
    'project.manage',
    'repository.connect',
  ]
  switch (role) {
    case 'owner':
      return [...admin, 'workspace.transfer', 'workspace.delete']
    case 'admin':
      return admin
    case 'maintainer':
      return maintain
    case 'developer':
      return work
    case 'viewer':
      return read
    default:
      return []
  }
}
export class Limiter {
  private readonly slots = new Map<string, { until: number; count: number }>()
  constructor(private readonly windowMs = 900_000) {}
  take(key: string, max: number, now = Date.now()) {
    const current = this.slots.get(key)
    if (!current || current.until <= now) {
      if (this.slots.size >= 10000) {
        for (const [k, v] of this.slots) if (v.until <= now) this.slots.delete(k)
        if (this.slots.size >= 10000) return 60
      }
      this.slots.set(key, { until: now + this.windowMs, count: 1 })
      return 0
    }
    if (current.count >= max) return Math.ceil((current.until - now) / 1000)
    current.count++
    return 0
  }
  forgive(key: string) {
    const current = this.slots.get(key)
    if (current && --current.count <= 0) this.slots.delete(key)
  }
}
export * from './mounts'

export * from './inference'

export * from './analysis'
export * from './learning'
export * from './bot'
export * from './bot-events'
export * from './github'
export * from './issue-center'
export * from './pr-review'
