import { pullReviewStore, RepositoryError } from '@merowl/storage'
import { allowedMounts, cost, prOutputLimit, prPrompt, prReport, prReviewSystem } from '@merowl/core'
import { approved, gateway, unseal } from '@merowl/ai'
import { Queue, Worker, type ConnectionOptions } from 'bullmq'
import { z } from 'zod'
import type { Pool } from 'pg'

export function startPrReviews(pool: Pool, connection: ConnectionOptions) {
  const store = pullReviewStore(pool, RepositoryError)
  const queue = new Queue('merowl-pr-reviews-v1', { connection })
  const problem = () => console.error('PR 审查队列暂不可用')
  const worker = new Worker(
    queue.name,
    async (job) => {
      const id = z.string().uuid().parse(job.data.taskId)
      let config
      try {
        config = await store.claim(id, allowedMounts, (c) => {
          if (!approved(c.endpoint)) return false
          return true
        })
      } catch (e) {
        const failure =
          e instanceof RepositoryError && e.code === 'ESTIMATE_STALE'
            ? 'PR_STALE'
            : e instanceof RepositoryError && e.code === 'ISSUE_STALE'
              ? 'ISSUE_STALE'
              : e instanceof RepositoryError && e.code === 'INDEX_REQUIRED'
                ? 'INDEX_REQUIRED'
                : e instanceof RepositoryError && e.code === 'POLICY_DENIED'
                  ? 'POLICY_DENIED'
                  : 'CHECK_FAILED'
        await store
          .finish(id, { input: null, output: null, cost: '0', failure }, 'reserved')
          .catch(() => undefined)
        return
      }
      if (!config) return
      let sent = false
      try {
        const key = config.secret
          ? await unseal(
              config.secret,
              config.workspaceId + ':' + (config.credentialId ?? config.modelId),
            )
          : undefined
        const client = gateway(config.endpoint, key)
        const content = prPrompt(config.context, config.evidence)
        sent = true
        const result = await client.complete(
          config.model,
          prReviewSystem(),
          content,
          prOutputLimit,
          true,
        )
        const free = Number(config.input) === 0 && Number(config.output) === 0
        const charged =
          result.input !== null && result.output !== null
            ? cost(result.input, result.output, config)
            : free
              ? '0'
              : null
        const bill = { input: result.input, output: result.output, cost: charged }
        if (!result.text) {
          await store.finish(id, { ...bill, failure: 'OUTPUT_INCOMPLETE' }, 'sending')
          return
        }
        const report = prReport(result.text, {
          pull: {
            number: config.context.pull.number,
            title: config.context.pull.title,
            baseRef: config.context.pull.baseRef,
            headRef: config.context.pull.headRef,
            baseSha: config.context.pull.baseSha,
            headSha: config.context.pull.headSha,
            mergeBaseSha: config.context.pull.mergeBaseSha,
            state: config.context.pull.state,
            merged: config.context.pull.merged,
          },
          snapshot: config.context.snapshot,
          issue: config.context.issue,
          links: config.context.links,
          files: config.files,
          totalFiles: config.totalFiles,
          filesTruncated: config.filesTruncated,
        })
        await store.finish(id, { ...bill, report }, 'sending')
      } catch {
        await store.finish(
          id,
          {
            input: null,
            output: null,
            cost: sent ? null : '0',
            failure: sent ? 'PROVIDER_UNKNOWN' : 'MODEL_CONFIG',
          },
          'sending',
        )
      }
    },
    { connection, concurrency: 1 },
  )
  worker.on('error', problem)
  queue.on('error', problem)
  worker.on('failed', problem)
  let polling = false
  const timer = setInterval(async () => {
    if (polling) return
    polling = true
    try {
      for (const row of await store.expired())
        await store.finish(
          row.id,
          {
            input: null,
            output: null,
            cost: row.status === 'reserved' ? '0' : null,
            failure: row.status === 'reserved' ? 'EXPIRED' : 'PROVIDER_UNKNOWN',
          },
          row.status,
        )
      for (const row of await store.next())
        await queue.add('review', { taskId: row.id }, { removeOnComplete: 100, removeOnFail: 100 })
    } catch {
      problem()
    } finally {
      polling = false
    }
  }, 2000)
  return async () => {
    clearInterval(timer)
    await worker.close()
    await queue.close()
  }
}
