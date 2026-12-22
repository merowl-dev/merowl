import { githubStore, RepositoryError } from '@merowl/storage'
import { allowedMounts, eventPlan } from '@merowl/core'
import { botConfig, eventKinds } from '@merowl/contracts'
import { z } from 'zod'
import type { Pool } from 'pg'
import { GithubFailure, githubReader, tokenManager } from './github'
const sample = z.object({
  event: eventKinds,
  labels: z.array(z.string()),
  title: z.string(),
  branch: z.string(),
  draft: z.boolean(),
  fromBot: z.boolean(),
})
export async function runGithub(store: ReturnType<typeof githubStore>, transport: typeof fetch = fetch) {
  const job = await store.claim()
  if (!job) return false
  const keys = () => allowedMounts(job.workspaceId)
  try {
    if (job.attempts > 3) throw new GithubFailure('RETRY_LIMIT')
    const c = await store.context(job, keys())
    if (job.kind === 'event') {
      const config = botConfig.parse({ ...z.record(z.string(), z.unknown()).parse(c.config), repoIds: [] })
      const plan = eventPlan(config, sample.parse(job.sample))
      await store.publish(job, keys(), { plan, matched: plan.matched })
    } else {
      if (!c.remote || c.remote.mountKey !== c.mountKey) throw new GithubFailure('SOURCE_DENIED')
      const grant =
        c.grantId && c.appId && c.installation
          ? { grantId: c.grantId, appId: c.appId, installation: c.installation }
          : undefined
      if (job.grantId && !grant) throw new GithubFailure('SOURCE_DENIED')
      const check = async () => {
        await store.context(job, keys())
        return true
      }
      const result =
        job.kind === 'pulls'
          ? await githubReader(
              c.remote,
              grant,
              transport,
              tokenManager(transport, Date.now, 'read', 'pull_requests'),
            ).pulls(check)
          : await githubReader(c.remote, grant, transport).issues(check)
      await store.publish(job, keys(), result)
    }
  } catch (e) {
    const reason =
      e instanceof GithubFailure
        ? e.message
        : e instanceof RepositoryError
          ? e.code
          : e instanceof z.ZodError
            ? 'RESPONSE_INVALID'
            : 'GITHUB_UNAVAILABLE'
    await store.fail(job, reason, reason === 'GITHUB_UNAVAILABLE')
  }
  return true
}
export function startGithub(pool: Pool) {
  const store = githubStore(pool, RepositoryError)
  let pending: Promise<unknown> | undefined
  const timer = setInterval(() => {
    if (!pending)
      pending = runGithub(store)
        .catch(() => console.error('GitHub 队列暂不可用'))
        .finally(() => (pending = undefined))
  }, 1200)
  return async () => {
    clearInterval(timer)
    await pending
  }
}
