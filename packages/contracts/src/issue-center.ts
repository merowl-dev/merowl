import { z } from 'zod'
export const issueRef = z.strictObject({
  number: z.number().int().positive().max(2147483647),
  updatedAt: z.string().datetime(),
})
const kind = z.enum(['bug', 'feature', 'question', 'docs', 'other', 'security'])
const priority = z.enum(['P0', 'P1', 'P2', 'P3'])
const version = z.number().int().positive().max(2147483646)
const note = z
  .string()
  .trim()
  .min(4)
  .max(500)
  .refine((v) => !v.includes('\0'))
const message = z
  .string()
  .trim()
  .max(1600)
  .refine((v) => !v.includes('\0'))
export const decideIssue = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('submit'),
    reviewer: z
      .string()
      .uuid()
      .transform((v) => v.toLowerCase())
      .optional(),
    version,
    kind,
    priority,
    reply: message,
    labels: z
      .array(z.enum(['bug', 'enhancement', 'documentation', 'question', 'needs-triage', 'help wanted']))
      .max(6),
  }),
  z.strictObject({ action: z.literal('verify'), version, note }),
  z.strictObject({ action: z.literal('approve'), version, note }),
  z.strictObject({ action: z.literal('reject'), version, note }),
  z.strictObject({ action: z.literal('publish'), version, confirmed: z.literal(true) }),
])
export type IssueTriage = {
  kind: z.infer<typeof kind>
  priority: z.infer<typeof priority>
  labels: string[]
  reply: string
  source: 'model' | 'rules'
}
export type IssueCase = Omit<IssueTriage, 'source'> & {
  id: string
  number: number
  analysisId: string
  version: number
  status: 'draft' | 'review' | 'approved' | 'rejected' | 'publishing' | 'published' | 'unknown'
  mine: boolean
  reviewer: string | null
  assigned: boolean
  restricted: boolean
  stale: boolean
  updatedAt: string
  decisions: { action: string; note: string; version: number; time: string }[]
}
