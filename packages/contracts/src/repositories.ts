import { z } from 'zod'
export const mountKey = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/)
export const gitRef = z
  .string()
  .max(180)
  .regex(/^[A-Za-z0-9_][A-Za-z0-9_.\/-]*$/)
  .refine((s) => !s.includes('..') && !s.includes('//') && !s.endsWith('/') && !s.endsWith('.'))
export const connectInput = z.strictObject({ projectId: z.string().uuid(), mountKey, ref: gitRef })
export const projectInput = z.strictObject({ name: z.string().trim().min(1).max(80) })
export type Repository = {
  github?: import('./github-sync').Remote | null
  id: string
  projectId: string
  mountKey: string
  ref: string
  generation: number
  status: 'active' | 'failed' | 'pending'
  jobStatus: 'queued' | 'running' | 'succeeded' | 'failed'
  taskId: string
  commit: string | null
  count: number
  failure: string | null
}
export type Catalog = { mounts: string[]; projects: { id: string; name: string }[]; items: Repository[] }
export type ConnectInput = z.infer<typeof connectInput>
