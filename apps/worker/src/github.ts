import { archive } from './archive'
import { sign, createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { z } from 'zod'
import { buildIndex } from './build-index'
import { manifest } from './local-git'
import { pullLinks } from '@merowl/core'
import type { Remote, GithubIssue } from '@merowl/contracts'
type Grant = { appId: string; installation: string; grantId: string }
type Credentials = { token: string; expires: number }
const headers = {
  Accept: 'application/vnd.github+json',
  'X-GitHub-Api-Version': '2026-03-10',
  'User-Agent': 'Merowl',
}
export class GithubFailure extends Error {}
const bad = (message: string): never => {
  throw new GithubFailure(message)
}
const url = 'https://api.github.com'
const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url')
const id = z.number().positive().int().safe()
export function tokenManager(
  transport: typeof fetch = fetch,
  now: () => number = Date.now,
  access: 'read' | 'write' = 'read',
  scope: 'issues' | 'pull_requests' = 'issues',
) {
  const cache = new Map<string, Credentials>(),
    pending = new Map<string, Promise<Credentials>>()
  const key = (g: Grant, r: Remote) =>
    [g.appId, g.installation, g.grantId, r.remoteId, scope].join(':')
  async function issue(g: Grant, r: Remote) {
    const file = process.env.MEROWL_GITHUB_PRIVATE_KEY_FILE,
      client = process.env.MEROWL_GITHUB_CLIENT_ID
    if (
      !file ||
      !client ||
      !isAbsolute(file) ||
      g.appId !== process.env.MEROWL_GITHUB_APP_ID ||
      !/^\d+$/.test(g.installation)
    )
      return bad('APP_CONFIG')
    const seconds = Math.floor(now() / 1000)
    const content =
      encode({ alg: 'RS256', typ: 'JWT' }) +
      '.' +
      encode({ iat: seconds - 60, exp: seconds + 540, iss: client })
    let jwt: string
    try {
      jwt =
        content + '.' + sign('RSA-SHA256', Buffer.from(content), await readFile(file)).toString('base64url')
    } catch {
      return bad('APP_KEY')
    }
    const wanted = scope === 'pull_requests' ? 'read' : access
    const resp = await transport(url + '/app/installations/' + g.installation + '/access_tokens', {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(12000),
      headers: { ...headers, 'Content-Type': 'application/json', Authorization: 'Bearer ' + jwt },
      body: JSON.stringify({
        repository_ids: [Number(r.remoteId)],
        permissions: scope === 'pull_requests' ? { pull_requests: wanted } : { issues: wanted },
      }),
    })
    if (!resp.ok) return bad('TOKEN_DENIED')
    const d = z
      .object({
        token: z.string().min(1),
        expires_at: z.string(),
        permissions: z.record(z.string(), z.string()),
        repositories: z.array(z.object({ id })).optional(),
      })
      .parse(await resp.json())
    const expires = Date.parse(d.expires_at)
    if (
      !Number.isFinite(expires) ||
      expires <= now() + 60000 ||
      d.permissions[scope] !== wanted ||
      Object.entries(d.permissions).some(([k, p]) => k !== scope && p !== 'read') ||
      (d.repositories && (d.repositories.length !== 1 || String(d.repositories[0]?.id) !== r.remoteId))
    )
      return bad('TOKEN_SCOPE')
    return { expires, token: d.token }
  }
  return {
    invalidate(g: Grant, r: Remote) {
      cache.delete(key(g, r))
    },
    async get(g: Grant, r: Remote) {
      const k = key(g, r)
      for (const [entry, cred] of cache) if (cred.expires <= now() + 60000) cache.delete(entry)
      const hit = cache.get(k)
      if (hit) return hit
      const wait = pending.get(k)
      if (wait) return wait
      const job = issue(g, r)
      pending.set(k, job)
      try {
        const result = await job
        cache.set(k, result)
        return result
      } finally {
        pending.delete(k)
      }
    },
  }
}
const tokens = tokenManager()
export function githubReader(
  remote: Remote,
  grant?: Grant,
  transport: typeof fetch = fetch,
  manager = tokens,
) {
  if (
    !/^[a-z0-9-]+\/[a-z0-9_.-]+$/i.test(remote.fullName) ||
    ['.', '..'].includes(remote.fullName.split('/')[1] ?? '')
  )
    throw new GithubFailure('SOURCE_DENIED')
  const path = url + '/repos/' + remote.fullName
  let remaining: number | null = null,
    expires: string | null = null
  async function get(suffix: string) {
    for (let i = 0; i < 2; i++) {
      const cred = grant ? await manager.get(grant, remote) : undefined
      if (cred) expires = new Date(cred.expires).toISOString()
      const response = await transport(path + suffix, {
        redirect: 'error',
        signal: AbortSignal.timeout(15000),
        headers: cred ? { ...headers, Authorization: 'Bearer ' + cred.token } : headers,
      })
      const value = response.headers.get('x-ratelimit-remaining')
      remaining = value && /^\d+$/.test(value) ? Number(value) : null
      if (grant && [401, 403, 404].includes(response.status)) {
        manager.invalidate(grant, remote)
        if (!i && response.status === 401) continue
      }
      if (response.status === 429 || (response.status === 403 && remaining === 0)) return bad('RATE_LIMIT')
      if (!response.ok) return bad(response.status >= 500 ? 'GITHUB_UNAVAILABLE' : 'GITHUB_DENIED')
      return {
        data: (await response.json()) as unknown,
        more: !!response.headers.get('link')?.includes('rel="next"'),
      }
    }
    return bad('GITHUB_DENIED')
  }
  async function verify() {
    const info = z.object({ id, full_name: z.string(), private: z.boolean() }).parse((await get('')).data)
    if (
      String(info.id) !== remote.remoteId ||
      info.full_name.toLowerCase() !== remote.fullName.toLowerCase() ||
      info.private
    )
      bad('SOURCE_DENIED')
  }
  return {
    get,
    verify,
    async download(sha: string, files: { path: string; oid: string }[], sizes: Map<string, number>) {
      if (!grant) return bad('SOURCE_DENIED')
      const cred = await manager.get(grant, remote)
      const response = await transport(path + '/zipball/' + sha, {
        redirect: 'manual',
        signal: AbortSignal.timeout(12000),
        headers: { ...headers, Authorization: 'Bearer ' + cred.token },
      })
      const location = response.headers.get('location')
      if (response.status !== 302 || !location) return bad('ARCHIVE_DENIED')
      try {
        return await archive(location, remote.fullName, sha, files, sizes, transport)
      } catch {
        return bad('ARCHIVE_INVALID')
      }
    },
    metrics: () => ({ remaining, expires }),
    async issues(check: () => Promise<boolean>) {
      await verify()
      const result = new Map<number, GithubIssue>()
      for (let page = 1; page <= 10; page++) {
        if (!(await check())) bad('SOURCE_DENIED')
        const { data, more } = await get(
          '/issues?state=all&sort=created&direction=asc&per_page=100&page=' + page,
        )
        const items = z
          .array(
            z.object({
              number: id,
              state: z.enum(['open', 'closed']),
              title: z.string(),
              body: z.string().nullable(),
              user: z.object({ login: z.string() }).nullable(),
              updated_at: z.string().datetime(),
              labels: z.array(z.union([z.string(), z.object({ name: z.string() })])),
              pull_request: z.unknown().optional(),
            }),
          )
          .parse(data)
        for (const item of items)
          if (!item.pull_request)
            result.set(item.number, {
              number: item.number,
              state: item.state,
              title: item.title,
              body: item.body ?? '',
              author: item.user?.login ?? null,
              labels: item.labels.map((x) => (typeof x === 'string' ? x : x.name)),
              updatedAt: item.updated_at,
            })
        if (!more) return { issues: [...result.values()], remaining, expires }
      }
      return bad('ISSUE_LIMIT')
    },
    async pulls(check: () => Promise<boolean>) {
      await verify()
      const pullItem = z.object({
        number: id,
        state: z.enum(['open', 'closed']),
        title: z.string(),
        body: z.string().nullable().optional(),
        user: z.object({ login: z.string() }).nullable().optional(),
        draft: z.boolean().optional(),
        merged_at: z.string().nullable().optional(),
        updated_at: z.string().datetime(),
        base: z.object({ ref: z.string(), sha: oid }),
        head: z.object({ ref: z.string(), sha: oid }),
      })
      const compareFile = z.object({
        filename: z.string(),
        previous_filename: z.string().nullable().optional(),
        status: z.string(),
        additions: z.number().int().min(0).max(1e9),
        deletions: z.number().int().min(0).max(1e9),
        changes: z.number().int().min(0).max(1e9),
        patch: z.string().nullable().optional(),
      })
      const compare = z.object({
        merge_base_commit: z.object({ sha: oid }),
        files: z.array(compareFile).max(5000).default([]),
        truncated: z.boolean().optional(),
      })
      type Sync = {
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
        links: ReturnType<typeof pullLinks>
        files: {
          path: string
          previousPath: string | null
          status: string
          additions: number
          deletions: number
          changes: number
          patch: string | null
          truncated: boolean
        }[]
      }
      const result: Sync[] = []
      for (let page = 1; page <= 2; page++) {
        if (!(await check())) bad('SOURCE_DENIED')
        const { data, more } = await get(
          '/pulls?state=all&sort=updated&direction=desc&per_page=100&page=' + page,
        )
        const items = z.array(pullItem).parse(data)
        for (const item of items) {
          const title = item.title.slice(0, 500),
            body = (item.body ?? '').slice(0, 20000)
          result.push({
            number: item.number,
            title,
            body,
            state: item.state,
            merged: !!item.merged_at,
            draft: !!item.draft,
            author: item.user?.login.slice(0, 100) ?? null,
            baseRef: item.base.ref.slice(0, 255),
            headRef: item.head.ref.slice(0, 255),
            baseSha: item.base.sha,
            headSha: item.head.sha,
            mergeBaseSha: null,
            compareError: null,
            filesTruncated: false,
            totalFiles: 0,
            updatedAt: item.updated_at,
            links: pullLinks(title, body, item.number),
            files: [],
          })
        }
        if (!more || result.length >= 200) break
      }
      const validPath = (value: string) =>
        value.length >= 1 &&
        value.length <= 1024 &&
        !/[\u0000\r\n]/.test(value) &&
        !value.startsWith('/')
      let compared = 0
      for (const pull of result) {
        if (pull.state !== 'open') continue
        if (compared >= 10) {
          pull.compareError = 'COMPARE_LIMIT'
          continue
        }
        compared++
        if (!(await check())) bad('SOURCE_DENIED')
        try {
          const raw = (
            await get('/compare/' + pull.baseSha + '...' + pull.headSha)
          ).data
          const cmp = compare.parse(raw)
          pull.mergeBaseSha = cmp.merge_base_commit.sha
          pull.totalFiles = cmp.files.length
          pull.filesTruncated = !!cmp.truncated || cmp.files.length > 80
          for (const file of cmp.files.slice(0, 80)) {
            if (!validPath(file.filename)) {
              pull.filesTruncated = true
              continue
            }
            let patch = file.patch ?? null
            let truncated = false
            if (patch !== null) {
              const clean = patch.replace(/\u0000/g, '')
              if (clean !== patch) truncated = true
              if (clean.length > 3000) {
                patch = clean.slice(0, 3000)
                truncated = true
              } else patch = clean
            }
            pull.files.push({
              path: file.filename,
              previousPath:
                file.previous_filename && validPath(file.previous_filename)
                  ? file.previous_filename
                  : null,
              status: file.status.slice(0, 32) || 'modified',
              additions: file.additions,
              deletions: file.deletions,
              changes: file.changes,
              patch,
              truncated,
            })
          }
        } catch (e) {
          if (e instanceof GithubFailure) {
            if (e.message === 'RATE_LIMIT' || e.message === 'SOURCE_DENIED') throw e
            pull.compareError =
              e.message === 'GITHUB_UNAVAILABLE' ? 'COMPARE_UNAVAILABLE' : 'COMPARE_DENIED'
          } else if (e instanceof z.ZodError) pull.compareError = 'COMPARE_INVALID'
          else throw e
        }
      }
      const unique = [...new Map(result.map((p) => [p.number, p])).values()]
      return { pulls: unique, remaining, expires }
    },
  }
}
const oid = z.string().regex(/^[a-f0-9]{40}$/)
type Context = {
  pin: (sha: string) => Promise<void>
  previous: () => Promise<Parameters<typeof buildIndex>[1]>
  check: () => Promise<boolean>
}
export async function scanGithub(
  remote: Remote,
  ref: string,
  ctx?: Context,
  transport: typeof fetch = fetch,
  grant?: Grant,
) {
  const reader = githubReader(remote, grant, transport)
  await reader.verify()
  const target = z
    .object({
      sha: oid,
      parents: z.array(z.object({ sha: oid })),
      commit: z.object({ tree: z.object({ sha: oid }) }),
    })
    .parse((await reader.get('/commits/' + encodeURIComponent(ref))).data)
  if (ctx) await ctx.pin(target.sha)
  const tree = z
    .object({
      sha: oid,
      truncated: z.boolean(),
      tree: z
        .array(
          z.object({
            path: z.string(),
            type: z.string(),
            mode: z.string(),
            sha: oid,
            size: z.number().int().min(0).optional(),
          }),
        )
        .max(60000),
    })
    .parse((await reader.get('/git/trees/' + target.commit.tree.sha + '?recursive=1')).data)
  if (tree.truncated || tree.sha !== target.commit.tree.sha) bad('TREE_LIMIT')
  const sizes = new Map<string, number>(),
    files: { oid: string; path: string }[] = []
  for (const row of tree.tree) {
    if (
      row.type !== 'blob' ||
      !['100644', '100755'].includes(row.mode) ||
      row.path.includes('\0') ||
      row.path.startsWith('/') ||
      row.size === undefined
    )
      continue
    const safe = manifest(row.mode + ' blob ' + row.sha + '\t' + row.path + '\0')[0]
    if (safe) {
      files.push(safe)
      sizes.set(row.sha, row.size)
    }
  }
  if (!ctx) return { commit: target.sha, files }
  let bundle: Map<string, Buffer> | undefined
  const read = async (ids: string[], sizeOnly: boolean) => {
    if (sizeOnly) return Buffer.from(ids.map((i) => sizes.get(i)).join('\n') + '\n')
    if (grant && !bundle && files.length > 12) {
      if (!(await ctx.check())) bad('SOURCE_DENIED')
      bundle = await reader.download(target.sha, files, sizes)
    }
    const result: Buffer[] = []
    for (const sha of ids) {
      if (!(await ctx.check())) bad('SOURCE_DENIED')
      const cached = bundle?.get(sha)
      const blob = cached
        ? { sha, content: cached.toString('base64') }
        : z
            .object({ sha: oid, content: z.string().max(400000), encoding: z.literal('base64') })
            .parse((await reader.get('/git/blobs/' + sha)).data)
      const bytes = Buffer.from(blob.content, 'base64')
      const header = 'blob ' + bytes.length + '\0'
      if (
        blob.sha !== sha ||
        bytes.length !== sizes.get(sha) ||
        createHash('sha1').update(header).update(bytes).digest('hex') !== sha
      )
        bad('BLOB_INVALID')
      result.push(Buffer.from(sha + ' blob ' + bytes.length + '\n'), bytes, Buffer.from('\n'))
    }
    return Buffer.concat(result)
  }
  const index = await buildIndex(files, await ctx.previous(), read, ctx.check)
  return { commit: target.sha, files, index: { ...index, parents: target.parents.map((p) => p.sha) } }
}
