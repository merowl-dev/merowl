import { readFile } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import { z } from 'zod'
import type { GitHubTarget } from '@merowl/contracts'
import { eventKinds } from '@merowl/contracts'
export function githubSettings(origin: string) {
  const appId = process.env.MEROWL_GITHUB_APP_ID ?? '',
    slug = process.env.MEROWL_GITHUB_APP_SLUG ?? '',
    clientId = process.env.MEROWL_GITHUB_CLIENT_ID ?? ''
  const oauthFile = process.env.MEROWL_GITHUB_CLIENT_SECRET_FILE ?? '',
    hookFile = process.env.MEROWL_GITHUB_WEBHOOK_SECRET_FILE ?? ''
  const ready =
    /^[1-9]\d{0,15}$/.test(appId) && /^[a-z0-9-]{1,80}$/.test(slug) && /^[a-zA-Z0-9_-]{5,100}$/.test(clientId)
  return {
    appId,
    clientId,
    oauthFile,
    hookFile,
    callback: origin + '/api/v1/github/callback',
    configured: ready && isAbsolute(oauthFile),
    webhook: ready && isAbsolute(hookFile) && hookFile !== oauthFile,
    installUrl: ready ? 'https://github.com/apps/' + slug + '/installations/new' : null,
  }
}
async function secret(path: string) {
  const value = (await readFile(path, 'utf8')).trim()
  if (value.length < 16 || value.length > 4096) throw Error('INVALID_CONFIG')
  return value
}
type Settings = ReturnType<typeof githubSettings>
const verifier = (key: string, state: string) =>
  createHmac('sha256', key)
    .update('pkce:' + state)
    .digest('base64url')
export async function authorize(settings: Settings, state: string) {
  if (!settings.configured) throw Error('CONFIG')
  const code = verifier(await secret(settings.oauthFile), state)
  return (
    'https://github.com/login/oauth/authorize?' +
    new URLSearchParams({
      client_id: settings.clientId,
      redirect_uri: settings.callback,
      state,
      code_challenge_method: 'S256',
      code_challenge: createHash('sha256').update(code).digest('base64url'),
    })
  )
}
const number = z.number().int().positive().safe()
const repo = z.object({ id: number, full_name: z.string() })
const installation = z.object({
  id: number,
  app_id: number,
  suspended_at: z.null(),
  permissions: z.record(z.string(), z.string()),
})
export async function verifyInstallation(
  settings: Settings,
  state: string,
  code: string,
  target: GitHubTarget,
  transport: typeof fetch = fetch,
) {
  if (!settings.configured) throw Error('CONFIG')
  const key = await secret(settings.oauthFile)
  const signal = AbortSignal.timeout(15000)
  const exchange = await transport('https://github.com/login/oauth/access_token', {
    method: 'POST',
    signal,
    redirect: 'error',
    headers: { Accept: 'application/json' },
    body: new URLSearchParams({
      client_id: settings.clientId,
      client_secret: key,
      code,
      redirect_uri: settings.callback,
      code_verifier: verifier(key, state),
    }),
  })
  if (!exchange.ok) throw Error('EXCHANGE')
  const { access_token } = z
    .object({ access_token: z.string().min(1).max(4096) })
    .parse(await exchange.json())
  async function get(path: string): Promise<unknown> {
    const response = await transport('https://api.github.com' + path, {
      signal,
      redirect: 'error',
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: 'Bearer ' + access_token,
        'User-Agent': 'Merowl',
        'X-GitHub-Api-Version': '2026-03-10',
      },
    })
    if (!response.ok) throw Error('DENIED')
    return response.json()
  }
  const account = z.object({ id: number }).parse(await get('/user'))
  const remote = repo
    .extend({ permissions: z.object({ admin: z.literal(true) }) })
    .parse(await get('/repos/' + target.fullName))
  if (remote.full_name.toLowerCase() !== target.fullName.toLowerCase()) throw Error('TARGET')
  let verified: z.infer<typeof installation> | undefined
  for (let i = 1; i <= 10; i++) {
    const { installations } = z
      .object({ installations: z.array(z.object({ id: number }).passthrough()) })
      .parse(await get('/user/installations?per_page=100&page=' + i))
    const hit = installations.find((x) => String(x.id) === target.installation)
    if (hit) {
      verified = installation.parse(hit)
      break
    }
    if (installations.length < 100) break
  }
  if (!verified || String(verified.app_id) !== settings.appId) throw Error('APP')
  for (let i = 1; i <= 10; i++) {
    const { repositories } = z
      .object({ repositories: z.array(repo) })
      .parse(await get('/user/installations/' + target.installation + '/repositories?per_page=100&page=' + i))
    if (
      repositories.some(
        (r) => r.id === remote.id && r.full_name.toLowerCase() === target.fullName.toLowerCase(),
      )
    ) {
      const { issues, pull_requests, contents, metadata } = verified.permissions
      return {
        remoteId: String(remote.id),
        accountId: String(account.id),
        permissions: { issues, pull_requests, contents, metadata },
      }
    }
    if (repositories.length < 100) break
  }
  throw Error('INSTALLATION')
}
export async function signed(settings: Settings, body: Buffer, header: unknown) {
  if (!settings.webhook || typeof header !== 'string' || !/^sha256=[0-9a-f]{64}$/.test(header)) return false
  const key = await secret(settings.hookFile)
  return timingSafeEqual(createHmac('sha256', key).update(body).digest(), Buffer.from(header.slice(7), 'hex'))
}
const subject = z.object({
  number: number.optional(),
  title: z.string(),
  labels: z.array(z.object({ name: z.string() })),
  pull_request: z.unknown().optional(),
  draft: z.boolean().optional(),
  base: z.object({ ref: z.string() }).optional(),
})
export function githubEvent(type: string, body: Buffer) {
  const data = z
    .object({
      action: z.string(),
      installation: z.object({ id: number }),
      repository: repo.optional(),
      sender: z.object({ type: z.string() }).optional(),
      issue: subject.optional(),
      pull_request: subject.optional(),
      repositories_removed: z.array(z.object({ id: number })).optional(),
    })
    .parse(JSON.parse(body.toString('utf8')))
  const installation = String(data.installation.id)
  if (type === 'installation' && ['deleted', 'suspend'].includes(data.action))
    return { kind: 'revoke' as const, installation }
  if (type === 'installation_repositories' && data.action === 'removed')
    return { kind: 'revoke' as const, installation, ids: data.repositories_removed?.map((x) => String(x.id)) }
  const event = eventKinds.safeParse(type + '.' + data.action)
  const item = type === 'pull_request' ? data.pull_request : data.issue
  if (!event.success || !item || !data.repository || !data.sender || item.pull_request) return
  return {
    kind: 'event' as const,
    installation,
    remoteId: String(data.repository.id),
    fullName: data.repository.full_name,
    sample: {
      event: event.data,
      number: item.number,
      title: item.title,
      labels: item.labels.map((x) => x.name),
      draft: item.draft ?? false,
      branch: item.base?.ref ?? '',
      fromBot: data.sender.type !== 'User',
    },
  }
}
