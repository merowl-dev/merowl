import { z } from 'zod'
import type { Answer } from './intelligence'
import { knowledgeKind } from './knowledge'
const id = z.string().uuid()
const text = (min: number, max: number) =>
  z
    .string()
    .trim()
    .min(min)
    .max(max)
    .refine((s) => !s.includes('\0'))
export const materialInput = z.strictObject({
  name: text(1, 180).refine((s) => !/[\\/\x00-\x1f]/.test(s) && /\.(pdf|txt|docx|md|markdown)$/i.test(s)),
  content: text(4, 40000),
})
export const batchInput = z
  .strictObject({
    modelId: id,
    items: z
      .array(z.strictObject({ id, line: z.number().int().min(1).max(1000000), material: z.boolean() }))
      .min(1)
      .max(32),
  })
  .refine((d) => new Set(d.items.map((i) => i.id + ':' + i.line)).size === d.items.length)
export const batchControl = z.strictObject({
  action: z.enum(['start', 'pause', 'resume', 'cancel']),
  version: z.number().int().positive(),
  confirmed: z.literal(true),
})
export const batchReview = z.strictObject({
  accept: z.boolean(),
  items: z
    .array(
      z.strictObject({ id, index: z.number().int().min(0).max(3), body: text(4, 300), kind: knowledgeKind }),
    )
    .min(1)
    .max(128),
})
export type Material = { id: string; name: string; digest: string; createdAt: string; size: number }
export type SourceSelection = z.infer<typeof batchInput>['items'][number]
export type BatchHeader = {
  id: string
  version: number
  model: string
  endpoint: string
  status: 'preview' | 'running' | 'paused' | 'cancelled'
  createdAt: string
  expires: string
  total: string
  count: number
}
export type Batch = BatchHeader & {
  rows: (Answer & {
    materialId: string | null
    reviews: Record<string, { accepted: boolean; entryId: string | null }>
  })[]
}
