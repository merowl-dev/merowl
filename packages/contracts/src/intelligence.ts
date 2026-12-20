import { botRef } from './bots'
import { z } from 'zod'
export type Location = { path: string; line: number; name: string }
export type GraphEdge = {
  kind: 'dependency' | 'call'
  source: Location
  target: Location | null
  label: string
  reason: 'path' | 'local' | 'import' | 'ambiguous' | 'unknown' | 'name'
}
export type ModuleMap = {
  catalog?: { path: string; document: boolean; line: number; names: string[] }[]
  modules: { path: string; files: number; definitions: number }[]
  edges: GraphEdge[]
  truncated: boolean
}
const price = z.number().finite().min(0).max(100000).multipleOf(0.0001)
export const endpointRequest = z.strictObject({
  endpoint: z.string().max(512).url(),
  key: z
    .string()
    .max(4096)
    .regex(/^[!-~]*$/)
    .optional(),
})
export const saveModel = endpointRequest
  .extend({
    credentialId: z.string().uuid().optional(),
    model: z
      .string()
      .trim()
      .min(1)
      .max(128)
      .regex(/^[a-zA-Z0-9._:/-]+$/),
    input: price,
    output: price,
    budget: price,
  })
  .refine((d) => !(d.key && d.credentialId))
export const modelChange = z.union([
  z.strictObject({ enabled: z.boolean() }),
  z.strictObject({ budget: price, previousBudget: price }),
])
export const modelId = z.object({ workspaceId: z.string().uuid(), modelId: z.string().uuid() })
export const promptInput = z
  .strictObject({
    bot: botRef.optional(),
    question: z
      .string()
      .trim()
      .min(2)
      .max(800)
      .refine((v) => !v.includes('\0')),
    modelId: z.string().uuid(),
    fileId: z.string().uuid().optional(),
    line: z.number().int().positive().max(1000000).optional(),
    mode: z.enum(['knowledge', 'extract']).optional(),
  })
  .refine((d) => (!d.line && d.mode !== 'extract') || !!d.fileId)
export const approveQuestion = z.strictObject({ confirmed: z.literal(true) })
export const requestPath = z.object({ id: z.string().uuid() })
export type Model = {
  credentialId: string | null
  credentialName?: string | null
  credentialEnabled?: boolean
  id: string
  endpoint: string
  model: string
  input: string
  output: string
  budget: string
  spent: string
  held: string
  enabled: boolean
  hasKey: boolean
  calls?: number
  tokens?: string
  unresolved?: number
}
export type Endpoint = { url: string; local: boolean }
export type ContextItem = {
  id: string
  fileId: string
  path: string
  line: number
  endLine: number
  excerpt: string
  digest: string
  oid: string
}
export type Candidate = { kind: import('./knowledge').KnowledgeKind; body: string; source: string }
export type Answer = {
  bot?: import('./bots').BotStamp | null
  context?: { mode?: 'knowledge' | 'extract'; knowledge?: import('./knowledge').KnowledgeRef[] } | null
  result?: { drafts?: Candidate[] } | null
  id: string
  modelId: string
  question: string
  status: 'preview' | 'queued' | 'sending' | 'done' | 'failed' | 'unknown'
  evidence: ContextItem[]
  estimate: number
  ceiling: number
  reserved: string
  expires: string
  answer: string | null
  citations: string[]
  inputTokens: number | null
  outputTokens: number | null
  cost: string | null
  failure: string | null
}
