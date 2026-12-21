import { issueRef } from './issue-center'
import { botRef } from './bots'
import { z } from 'zod'
import type { Answer } from './intelligence'
export const issueInput = z
  .strictObject({
    bot: botRef.optional(),
    issue: issueRef.optional(),
    question: z
      .string()
      .trim()
      .min(4)
      .max(800)
      .refine((s) => !s.includes('\0')),
    modelId: z.string().uuid(),
    fileId: z.string().uuid().optional(),
    line: z.number().int().min(1).max(1000000).optional(),
    useKnowledge: z.boolean().default(false),
    automatic: z.boolean().default(false),
  })
  .refine((d) => !d.line || d.fileId)
export const reviewInput = z
  .strictObject({
    version: z.number().int().positive(),
    propose: z.boolean().optional(),
    rating: z.enum(['correct', 'partial', 'incorrect', 'confirmed']),
    note: z
      .string()
      .trim()
      .max(1600)
      .refine((s) => !s.includes('\0')),
  })
  .refine((v) => v.rating === 'correct' || v.note.length >= 4)
  .refine((v) => !v.propose || (v.note.length >= 4 && v.note.length <= 380))
export type Review = z.infer<typeof reviewInput> & { createdAt: string; actorId: string }
export type Plan = {
  hypothesis: string
  tool: 'symbol' | 'call' | 'text' | 'related'
  query: string
  check: string
}
export type AnalysisReport = {
  anchor?: { id: string; quote: string; line: number }
  triage?: import('./issue-center').IssueTriage
  summary: string
  hypothesis: string
  support: string[]
  counter: string
  missing: string[]
  impact: string
  steps: string[]
  tests: string[]
  acceptance: string[]
  level: number
  warnings: string[]
}
export type Round = Omit<Answer, 'context' | 'result'> & {
  phase: 'plan' | 'refine' | 'report'
  analysisId: string
  context: {
    reviewer?: { model: string; endpoint: string; input?: string; output?: string }
    adaptive?: boolean
    issue?: { number: number; updatedAt: string }
    knowledge?: import('./knowledge').KnowledgeRef[]
    automatic: boolean
    model: string
    endpoint: string
    plan?: Plan
    trace?: string[]
    limit: string
  }
  result: AnalysisReport | null
}
export type Investigation = { rounds: Round[]; reviews: Review[]; commit: string }
export type RunItem = {
  issue?: { number: number }
  id: string
  question: string
  createdAt: string
  status: string
  phase: string
}
