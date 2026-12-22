import { z } from 'zod'
import { gitRef } from './repositories'
export const githubConnect = z.strictObject({
  projectId: z.string().uuid(),
  remoteId: z.string().regex(/^\d{1,15}$/),
  ref: gitRef,
})
export const issueSync = z.strictObject({ access: z.enum(['public', 'installation']) })
export type Remote = { fullName: string; remoteId: string; mountKey: string }
export type GithubWork = {
  id: string
  repoId: string
  kind: 'event' | 'issues' | 'pulls'
  event: string | null
  status: string
  createdAt: string
  finishedAt: string | null
  attempts: number
  failure: string | null
  count: number | null
  remaining: number | null
  expires: string | null
  installation: boolean
}
export type GithubDashboard = {
  targets: Remote[]
  jobs: GithubWork[]
  app: boolean
  webhook: boolean
  callback: string
  installUrl: string | null
  grants: { repoId: string; remoteId: string; installation: string; checkedAt: string }[]
}
export type GithubIssue = {
  number: number
  title: string
  author: string | null
  body: string
  labels: string[]
  updatedAt: string
  state: 'open' | 'closed'
}
