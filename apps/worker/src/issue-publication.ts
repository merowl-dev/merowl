import { issueStore, RepositoryError, fingerprint } from '@merowl/storage'
import { allowedMounts } from '@merowl/core'
import { z } from 'zod'
import { tokenManager } from './github'
import type { Pool } from 'pg'
type Authorized = NonNullable<Awaited<ReturnType<ReturnType<typeof issueStore>['take']>>>
export async function publishIssue(
  { row, grant }: Authorized,
  token: string,
  transport: typeof fetch = fetch,
  progress: (step: 'sending' | 'partial') => void = () => {},
) {
  const { fullName, remoteId } = grant.remote
  if (!/^[a-z0-9-]+\/[\w.-]+$/i.test(fullName) || !Number.isSafeInteger(row.number) || row.number <= 0)
    throw Error('SCOPE')
  const base = 'https://api.github.com/repos/' + fullName
  const request = async (path: string, data?: object) => {
    const res = await transport(base + path, {
      method: data ? 'POST' : 'GET',
      redirect: 'error',
      signal: AbortSignal.timeout(10000),
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: 'Bearer ' + token,
        'User-Agent': 'Merowl',
        'X-GitHub-Api-Version': '2026-03-10',
        'Content-Type': 'application/json',
      },
      body: data ? JSON.stringify(data) : undefined,
    })
    if (!res.ok) throw Error('PROVIDER')
    return res.json()
  }
  const metadata = z
    .object({ id: z.number().int().safe(), private: z.literal(false), full_name: z.string() })
    .parse(await request(''))
  if (String(metadata.id) !== remoteId || metadata.full_name.toLowerCase() !== fullName) throw Error('SCOPE')
  const path = '/issues/' + row.number
  const current = z
    .object({
      number: z.number(),
      state: z.literal('open'),
      title: z.string(),
      body: z.string().nullable(),
      updated_at: z.string(),
      pull_request: z.never().optional(),
    })
    .parse(await request(path))
  if (
    current.number !== row.number ||
    fingerprint({ ...current, updatedAt: current.updated_at }) !== row.stamp.digest
  )
    throw Error('STALE')
  progress('sending')
  if (row.labels.length) {
    await request(path + '/labels', { labels: row.labels })
    if (row.reply) progress('partial')
  }
  if (row.reply) await request(path + '/comments', { body: row.reply + '\n\n<!-- merowl:' + row.id + ' -->' })
}
export function startPublication(pool: Pool) {
  const store = issueStore(pool, RepositoryError)
  let pending: Promise<void> | undefined
  const timer = setInterval(() => {
    if (pending || process.env.MEROWL_GITHUB_ALLOW_ISSUE_WRITES !== '1') return
    pending = (async () => {
      const job = await store.take(allowedMounts)
      if (!job) return
      let outcome: 'blocked' | 'partial' | 'uncertain' | 'published' = 'blocked'
      try {
        const credentials = await tokenManager(fetch, Date.now, 'write').get(job.grant, job.grant.remote)
        await publishIssue(job, credentials.token, fetch, (step) => {
          outcome = step === 'sending' ? 'uncertain' : 'partial'
        })
        outcome = 'published'
      } finally {
        await store.complete(job.row.id, outcome)
      }
    })()
      .catch(() => console.error('Issue 发布未确认，请核对远端，禁止自动重试'))
      .finally(() => (pending = undefined))
  }, 3000)
  return async () => {
    clearInterval(timer)
    await pending
  }
}
