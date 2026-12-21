import { scanGithub, GithubFailure } from './github'
import { revision } from './build-index'
import { Queue, Worker, type ConnectionOptions } from 'bullmq'
import { allowedMounts } from '@merowl/core'
import { repositoryStore } from '@merowl/storage'
import { z } from 'zod'
import type { Pool } from 'pg'
import { scanLocal } from './local-git'
const wake = z.strictObject({ taskId: z.string().uuid() })
export function startIndexer(pool: Pool, connection: ConnectionOptions) {
  const store = repositoryStore(pool)
  const name = 'merowl-index-v1'
  const queue = new Queue(name, { connection })
  const fail = () => console.error('本地仓库队列暂不可用')
  queue.on('error', fail)
  const worker = new Worker(
    name,
    async (task) => {
      const { taskId } = wake.parse(task.data)
      const job = await store.claim(taskId)
      if (!job) return
      const allowed = () => allowedMounts(job.workspaceId).includes(job.mountKey)
      const root = process.env.MEROWL_MOUNT_ROOT
      if ((!root && !job.github) || !allowed() || !(await store.authorized(job)))
        return store.finish(job, { failure: 'SOURCE_DENIED' })
      const started = Date.now()
      if (job.github) {
        try {
          if (job.github.mountKey !== job.mountKey) throw new GithubFailure('SOURCE_DENIED')
          const grant = job.grantId ? await store.grant(job) : undefined
          if (job.grantId && !grant) throw new GithubFailure('SOURCE_DENIED')
          const result = await scanGithub(
            job.github,
            job.pinned ?? job.ref,
            job.source
              ? {
                  pin: (commit) => store.code.pin(job, commit),
                  previous: () => store.code.previous(job, revision),
                  check: async () => {
                    if (Date.now() - started > 75000) throw new GithubFailure('INDEX_LIMIT')
                    return allowed() && (await store.authorized(job))
                  },
                }
              : undefined,
            fetch,
            grant,
          )
          return store.finish(job, result)
        } catch (e) {
          return store.finish(job, { failure: e instanceof GithubFailure ? e.message : 'GITHUB_UNAVAILABLE' })
        }
      }
      if (!root) return store.finish(job, { failure: 'SOURCE_DENIED' })

      const result = await scanLocal(
        root,
        job.mountKey,
        job.pinned ?? job.ref,
        job.source
          ? {
              pin: (commit) => store.code.pin(job, commit),
              previous: () => store.code.previous(job, revision),
              check: async () => {
                if (Date.now() - started > 75000) throw Error('INDEX_LIMIT')
                return allowed() && (await store.authorized(job))
              },
            }
          : undefined,
      )
      return store.finish(job, result)
    },
    { connection, concurrency: 1 },
  )
  worker.on('error', fail)
  worker.on('failed', fail)
  let sending = false
  const timer = setInterval(async () => {
    if (sending) return
    sending = true
    try {
      for (const { id } of await store.dispatch()) {
        await queue.add('connect', { taskId: id }, { removeOnComplete: 100, removeOnFail: 100 })
      }
    } catch {
      fail()
    } finally {
      sending = false
    }
  }, 1000)
  return async () => {
    clearInterval(timer)
    await worker.close()
    await queue.close()
  }
}
