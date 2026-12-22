import { z } from 'zod'
const number = z.number().int().positive().max(2147483647)
const modelId = z.string().uuid()
const focus = z
  .string()
  .trim()
  .max(300)
  .refine((v) => !v.includes('\0'))
export const prSync = z.strictObject({ access: z.enum(['public', 'installation']) })
export const prEstimate = z.strictObject({
  modelId,
  issueNumber: number.optional(),
  focus: focus.optional(),
})
export const prConfirm = z.strictObject({ confirmed: z.literal(true) })
export type PullLink = { issueNumber: number; relation: 'fixes' | 'refs'; source: 'title' | 'body' }
export type PullFile = {
  path: string
  previousPath: string | null
  status: string
  additions: number
  deletions: number
  changes: number
  patch: string | null
  truncated: boolean
}
export type GithubPull = {
  number: number
  title: string
  body: string
  state: 'open' | 'closed'
  merged: boolean
  draft: boolean
  author: string | null
  baseRef: string
  headRef: string
  baseSha: string
  headSha: string
  mergeBaseSha: string | null
  compareError: string | null
  filesTruncated: boolean
  totalFiles: number
  updatedAt: string
  fetchedAt: string
  links: PullLink[]
  files?: PullFile[]
  latest?: PrReview | null
  stale?: boolean
  staleReasons?: string[]
}
export type PrReviewStatus = 'preview' | 'queued' | 'sending' | 'done' | 'failed' | 'unknown'
export type PrFinding = {
  risk: 'high' | 'medium' | 'low'
  path: string
  line: number | null
  title: string
  detail: string
  suggestion: string
  excerpt: string
}
export type PrReviewReport = {
  pullNumber: number
  headSha: string
  baseSha: string
  mergeBaseSha: string
  snapshotCommit: string
  issue: { number: number; title: string; updatedAt: string } | null
  summary: string
  impact: string
  issueAlignment: string
  requirements: string[]
  findings: PrFinding[]
  filesReviewed: number
  totalFiles: number
  testsChanged: string[]
  testsExecuted: 'not_run'
  testGaps: string[]
  risks: string[]
  urgency: 'unknown'
  recommendation: 'approve' | 'attention' | 'changes' | 'defer' | 'unknown'
  missing: string[]
  warnings: string[]
  source: 'model' | 'fallback'
}
export type PrReview = {
  id: string
  pullNumber: number
  version: number | null
  status: PrReviewStatus
  modelId: string
  model: string
  endpoint: string
  headSha: string
  baseSha: string
  mergeBaseSha: string
  snapshotCommit: string
  issueNumber: number | null
  issueUpdatedAt: string | null
  focus: string
  estimate: number
  ceiling: number
  reserved: string
  inputTokens: number | null
  outputTokens: number | null
  cost: string | null
  failure: string | null
  expires: string
  createdAt: string
  finishedAt: string | null
  stale: boolean
  staleReasons: string[]
  report: PrReviewReport | null
}
export type GithubPullDetail = GithubPull & {
  files: PullFile[]
  reviews: PrReview[]
  latest: PrReview | null
  stale: boolean
  staleReasons: string[]
}
export type PrEvidence = { id: string; kind: 'diff' | 'base' | 'test' | 'caller'; path: string; excerpt: string }
export type PrPreview = {
  review: PrReview
  evidence: PrEvidence[]
  context: {
    focus: string
    snapshot: { id: string; commit: string }
    pull: {
      number: number
      title: string
      body: string
      state: string
      merged: boolean
      draft: boolean
      author: string | null
      baseRef: string
      headRef: string
      baseSha: string
      headSha: string
      mergeBaseSha: string
    }
    issue: { number: number; title: string; body: string; state: string; updatedAt: string } | null
    links: PullLink[]
    changedFiles: {
      path: string
      status: string
      additions: number
      deletions: number
      previousPath?: string
      truncated: boolean
    }[]
    totalFiles: number
    filesTruncated: boolean
  }
}
