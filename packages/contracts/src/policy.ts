import { z } from 'zod'
import { endpointRequest } from './intelligence'
const id = z.string().uuid()
const version = z.number().int().min(0).max(2147483646)
const amount = z.number().finite().min(0).max(100000000).multipleOf(0.0001)
export const task = z.enum(['default', 'ask', 'analysis', 'extract', 'batch', 'issue', 'issue_review', 'pr'])
export type Task = z.infer<typeof task>
export const discoverInput = endpointRequest
  .extend({ credentialId: id.optional() })
  .refine((d) => !(d.key && d.credentialId))
export const credentialInput = endpointRequest.extend({
  name: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .regex(/^[\p{L}\p{N} _.-]+$/u),
  key: z
    .string()
    .min(1)
    .max(4096)
    .regex(/^[!-~]+$/),
})
export const credentialPatch = z.union([
  z.strictObject({ version, enabled: z.boolean() }),
  z.strictObject({ version, key: credentialInput.shape.key }),
])
export const routeInput = z.strictObject({ repoId: id, task, modelId: id.nullable(), version })
export const capInput = z
  .strictObject({
    scope: z.enum(['workspace', 'project', 'repo', 'credential', 'task']),
    target: z.string().max(64),
    amount: amount.nullable(),
    version,
  })
  .refine((d) =>
    d.scope === 'workspace'
      ? d.target === '*'
      : d.scope === 'task'
        ? task.safeParse(d.target).success && d.target !== 'default'
        : id.safeParse(d.target).success,
  )
export const settleInput = z.strictObject({
  cost: z.string().regex(/^\d{1,10}(\.\d{1,8})?$/),
  confirmed: z.literal(true),
})
export type Credential = { id: string; endpoint: string; name: string; enabled: boolean; version: number }
export type Binding = z.infer<typeof routeInput>
export type Cap = Omit<z.infer<typeof capInput>, 'amount'> & {
  amount: string | null
  used: string
  held: string
}
export type Usage = {
  day: string
  provider: string
  model: string
  repoId: string | null
  task: string
  calls: number
  tokens: string
  cost: string
  pending: number
}
export type Attempt = {
  botId?: string | null
  botVersion?: number | null
  id: string
  repoId: string | null
  credentialId: string | null
  credentialVersion: number | null
  model: string
  endpoint: string
  task: string
  createdAt: string
  status: string
  failure: string | null
  cost: string | null
  input: number | null
  output: number | null
  held: string
  duration: number | null
  reconciled: boolean
}
export type Policy = {
  credentials: Credential[]
  bindings: Binding[]
  limits: Cap[]
  usage: Usage[]
  calls: Attempt[]
}
