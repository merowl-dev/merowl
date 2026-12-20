import { z } from 'zod'
export const knowledgeKind = z.enum(['module', 'business', 'architecture', 'style'])
const body = z
  .string()
  .trim()
  .min(4)
  .max(300)
  .refine((s) => !s.includes('\0'))
const id = z.string().uuid()
const version = z.number().int().positive().max(2147483646)
export const knowledgeSearch = z.strictObject({
  query: z
    .string()
    .trim()
    .min(1)
    .max(160)
    .refine((s) => !s.includes('\0')),
})
export const knowledgeInput = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('confirm'),
    kind: knowledgeKind,
    body,
    questionId: id.optional(),
    material: z.strictObject({ id, line: z.number().int().positive().max(40000) }).optional(),
    source: z.strictObject({ fileId: id, line: z.number().int().min(1).max(1000000) }).optional(),
  }),
  z.strictObject({
    action: z.literal('review'),
    id,
    version,
    body,
    source: z.strictObject({ fileId: id, line: z.number().int().min(1).max(1000000) }).optional(),
  }),
  z.strictObject({ action: z.literal('edit'), id, version, body }),
  z.strictObject({ action: z.literal('retire'), id, version }),
  z.strictObject({ action: z.literal('dismiss'), id }),
  z.strictObject({
    action: z.literal('resolve'),
    first: id,
    second: id,
    firstVersion: version,
    secondVersion: version,
    outcome: z.enum(['first', 'second', 'both', 'neither']),
    note: z
      .string()
      .trim()
      .min(4)
      .max(500)
      .refine((s) => !s.includes('\0')),
  }),
])
export type KnowledgeKind = z.infer<typeof knowledgeKind>
export type KnowledgeRef = {
  materialId?: string | null
  channels?: string[]
  score?: number
  id: string
  version: number
  kind: KnowledgeKind
  body: string
  path: string | null
  fileId: string | null
  line: number | null
}
type Revision = { version: number; body: string; editor: string; updatedAt: string }
export type Conflict = {
  first: string
  second: string
  firstVersion: number
  secondVersion: number
  reason: string
}
export type Decision = Omit<Conflict, 'reason'> & {
  id: string
  actorId: string
  createdAt: string
  outcome: 'first' | 'second' | 'both' | 'neither'
  note: string
  pair: [KnowledgeRef, KnowledgeRef]
}
export type Library = {
  conflicts: Conflict[]
  decisions: Decision[]
  entries: (KnowledgeRef &
    Revision & {
      origin: {
        commit: string
        id: string
        snapshot: string
        version: number
        path: string | null
        line: number | null
      } | null
      reason: 'changed' | 'missing' | 'lineage' | 'unbound' | null
      active: boolean
      history: Revision[]
    })[]
  questions: {
    id: string
    question: string
    path: string | null
    fileId: string | null
    line: number | null
    status: 'pending' | 'answered' | 'dismissed'
    entryId: string | null
    analysisId: string
  }[]
}
