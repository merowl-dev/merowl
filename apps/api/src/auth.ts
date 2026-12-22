import {
  extractSystem,
  botSystem,
  systemPrompt,
  knowledgeSystem,
  knowledgePrompt,
  phaseQuote,
  totalLimit,
  analysisPrompt,
  maxPromptBytes,
  fitPrEvidence,
  prMaxPromptBytes,
  prOutputLimit,
  prPrompt,
  prReviewSystem,
} from '@merowl/core'
import { batchQuestion } from '@merowl/storage'
import { eventPlan } from '@merowl/core'
import { githubSettings, authorize, verifyInstallation, signed, githubEvent } from './github'
import { handoff } from './handoff'
import { endpoints, gateway, seal, unseal } from '@merowl/ai'
import { cost, estimateTokens, evidence, maxOutput, prompt, keywords } from '@merowl/core'
import { Queue } from 'bullmq'
import { createHmac, randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { isAbsolute, resolve } from 'node:path'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { z } from 'zod'
import * as contract from '@merowl/contracts'
import {
  Limiter,
  digest,
  matchesSecret,
  opaqueToken,
  passwordHash,
  passwordMatches,
  permissions,
} from '@merowl/core'
import { localMounts, githubRepositories, allowedMounts } from '@merowl/core'
import { createStore, RepositoryError } from '@merowl/storage'

class Problem extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly fields?: contract.Problem['errors'],
  ) {
    super(code)
  }
}
function parse<T>(schema: z.ZodType<T>, data: unknown) {
  const result = schema.safeParse(data)
  if (!result.success)
    throw new Problem(
      422,
      'VALIDATION_FAILED',
      result.error.issues.map((issue) => ({ field: issue.path.join('.'), reason: issue.code })),
    )
  return result.data
}

export function browserPolicy(origin: string, local: boolean) {
  const http = local && /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)
  if ((!http && !origin.startsWith('https://')) || new URL(origin).origin !== origin)
    throw Error('请配置 MEROWL_ORIGIN')
  return { origin, http }
}

export async function authRoutes(app: FastifyInstance) {
  const store = createStore()
  app.addHook('onClose', async () => {
    await store.close()
  })
  const dev = process.env.NODE_ENV !== 'production' && !process.env.HOST
  const { origin, http } = browserPolicy(
    process.env.MEROWL_ORIGIN ?? (dev ? 'http://localhost:5173' : ''),
    process.env.MEROWL_LOCAL_HTTP === '1' || dev,
  )
  const cookie = http ? 'merowl_dev_session' : '__Host-merowl_session'
  const dummy = await passwordHash(opaqueToken())
  const limiter = new Limiter()
  const cursorKey = opaqueToken()
  const cursor = (user: string, id: string) =>
    id +
    '.' +
    createHmac('sha256', cursorKey)
      .update(user + ':' + id)
      .digest('base64url')
  function setCookie(reply: FastifyReply, value = '') {
    reply.header(
      'Set-Cookie',
      cookie +
        '=' +
        value +
        '; HttpOnly; Path=/; SameSite=Lax; Max-Age=' +
        (value ? '43200' : '0') +
        (http ? '' : '; Secure'),
    )
  }
  function token(req: FastifyRequest) {
    const values = (req.headers.cookie ?? '')
      .split(';')
      .map((s) => s.trim())
      .filter((s) => s.startsWith(cookie + '='))
    if (values.length > 1) throw new Problem(400, 'MALFORMED_REQUEST')
    const value = values[0]?.slice(cookie.length + 1)
    return value && /^[a-zA-Z0-9_-]{43}$/.test(value) ? digest(value) : undefined
  }
  async function requireSession(req: FastifyRequest, touch = true) {
    const key = token(req)
    const session = key && (await store.session(key, touch))
    if (!session) throw new Problem(401, 'SESSION_REQUIRED')
    return session
  }
  function limit(reply: FastifyReply, key: string, n: number) {
    const seconds = limiter.take(key, n)
    if (seconds) {
      reply.header('Retry-After', seconds)
      throw new Problem(429, 'RATE_LIMITED')
    }
  }
  function failure(reply: FastifyReply, status: number, code: string, errors?: contract.Problem['errors']) {
    const requestId = String(reply.getHeader('X-Request-Id') || randomUUID())
    if (status === 401 || status === 403 || status >= 500)
      console.warn(JSON.stringify({ requestId, code, status }))
    return reply
      .header('X-Request-Id', requestId)
      .code(status)
      .type('application/problem+json')
      .send({
        type: '/problems/' + code.toLowerCase().replaceAll('_', '-'),
        title: status >= 500 ? '服务暂不可用' : '请求未通过',
        code,
        status,
        requestId,
        errors,
      })
  }
  app.addHook('onRequest', async (req, reply) => {
    reply.header('X-Request-Id', randomUUID()).header('Cache-Control', 'no-store')
    if (
      req.method === 'POST' &&
      req.url === '/api/v1/github/webhook' &&
      req.routeOptions.url === '/api/v1/github/webhook'
    )
      return
    if (!['HEAD', 'GET'].includes(req.method)) {
      if (req.headers.origin !== origin || req.headers['x-merowl-request'] !== 'web')
        throw new Problem(403, 'ORIGIN_REJECTED')
      if (
        (Number(req.headers['content-length']) > 0 || req.headers['transfer-encoding']) &&
        !/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')
      )
        throw new Problem(415, 'UNSUPPORTED_MEDIA_TYPE')
    }
  })
  app.setErrorHandler((error, req, reply) => {
    if (error instanceof RepositoryError) return failure(reply, error.status, error.code)
    if (error instanceof Problem) return failure(reply, error.status, error.code, error.fields)
    const status = error instanceof Error && 'statusCode' in error ? error.statusCode : undefined
    if (status === 413) return failure(reply, 413, 'BODY_TOO_LARGE')
    if (status === 400) return failure(reply, 400, 'MALFORMED_REQUEST')
    if (status === 415) return failure(reply, 415, 'UNSUPPORTED_MEDIA_TYPE')
    return failure(reply, 503, 'DEPENDENCY_UNAVAILABLE')
  })
  app.get('/setup/status', async () => ({ initialized: await store.initialized() }))
  app.post('/setup', async (req, reply) => {
    if (await store.initialized()) throw new Problem(409, 'SETUP_COMPLETED')
    limit(reply, 'setup:' + req.ip, 10)
    const file =
      process.env.MEROWL_SETUP_FILE ?? (dev ? resolve(__dirname, '../../../.secrets/setup-token') : undefined)
    const supplied = req.headers['x-merowl-setup']
    const expected =
      file && isAbsolute(file)
        ? await readFile(resolve(file), 'utf8')
            .then((s) => s.trim())
            .catch(() => null)
        : null
    if (!expected || expected.length < 32) throw new Problem(503, 'SETUP_UNAVAILABLE')
    if (typeof supplied !== 'string' || !matchesSecret(expected, supplied))
      throw new Problem(403, 'SETUP_DENIED')
    const input = parse(contract.setup, req.body)
    const id = await store.setup({
      login: input.login,
      email: input.email,
      workspaceName: input.workspaceName,
      passwordHash: await passwordHash(input.password),
    })
    if (!id) throw new Problem(409, 'SETUP_COMPLETED')
    return reply.code(201).send({ initialized: true, workspaceId: id })
  })
  app.post('/auth/login', async (req, reply) => {
    if (!(await store.initialized())) throw new Problem(409, 'SETUP_REQUIRED')
    const data = parse(contract.login, req.body)
    const ip = 'login:' + req.ip
    const key = 'account:' + digest(data.identifier.toLowerCase())
    limit(reply, ip, 60)
    limit(reply, key, 10)
    const u = await store.findUser(data.kind, data.identifier)
    const valid = await passwordMatches(u?.passwordHash ?? dummy, data.password)
    if (!valid || !u || u.disabledAt) throw new Problem(401, 'INVALID_CREDENTIALS')
    const raw = opaqueToken()
    if (!(await store.open(u.id, u.passwordVersion, digest(raw), token(req))))
      throw new Problem(401, 'INVALID_CREDENTIALS')
    limiter.forgive(ip)
    limiter.forgive(key)
    const session = await store.session(digest(raw))
    if (!session) throw new Problem(401, 'SESSION_REQUIRED')
    setCookie(reply, raw)
    return session
  })
  app.get('/auth/session', (req) => requireSession(req, false))
  app.post('/auth/logout', async (req, reply) => {
    const key = token(req)
    if (key) await store.logout(key)
    setCookie(reply)
    return reply.code(204).send()
  })
  async function revoke(req: FastifyRequest, reply: FastifyReply, change: boolean) {
    const session = await requireSession(req)
    const input = change ? parse(contract.password, req.body) : parse(contract.reauth, req.body)
    const key = 'reauth:' + session.userId
    limit(reply, key, 10)
    const user = await store.findUser('id', session.userId)
    if (!user || !(await passwordMatches(user.passwordHash, input.currentPassword)))
      throw new Problem(403, 'REAUTH_FAILED')
    const next =
      'newPassword' in input && typeof input.newPassword === 'string'
        ? await passwordHash(input.newPassword)
        : undefined
    if (!(await store.revokeAll(user.id, user.passwordVersion, token(req)!, next)))
      throw new Problem(401, 'SESSION_REQUIRED')
    limiter.forgive(key)
    setCookie(reply)
    return reply.code(204).send()
  }
  app.put('/auth/password', (req, reply) => revoke(req, reply, true))
  app.post('/auth/logout-all', (req, reply) => revoke(req, reply, false))
  app.get('/workspaces', async (req) => {
    const { userId } = await requireSession(req)
    const page = parse(contract.paging, req.query)
    const id = page.cursor?.split('.')[0]
    if (
      page.cursor &&
      (!id || !z.string().uuid().safeParse(id).success || !matchesSecret(page.cursor, cursor(userId, id)))
    )
      throw new Problem(400, 'INVALID_CURSOR')
    const items = await store.workspaceList(userId, page.limit + 1, undefined, id)
    const more = items.length > page.limit
    if (more) items.pop()
    return { items, nextCursor: more ? cursor(userId, items.at(-1)!.id) : null }
  })
  app.get('/workspaces/:workspaceId/me', async (req) => {
    const { userId } = await requireSession(req)
    const { workspaceId } = parse(contract.workspacePath, req.params)
    const [workspace] = await store.workspaceList(userId, 1, workspaceId)
    if (!workspace) throw new Problem(404, 'NOT_FOUND')
    return { workspace, permissions: permissions(workspace.role) }
  })
  const base = '/workspaces/:workspaceId'
  async function scope(req: FastifyRequest, write = false, touch = true) {
    const session = await requireSession(req, touch)
    const { workspaceId } = parse(z.object({ workspaceId: z.string().uuid() }), req.params)
    const [membership] = await store.workspaceList(session.userId, 1, workspaceId)
    if (!membership) throw new Problem(404, 'NOT_FOUND')
    if (write && !permissions(membership.role).includes('repository.connect'))
      throw new Problem(403, 'FORBIDDEN')
    return { workspaceId, userId: session.userId }
  }
  app.get(base + '/repositories', async (req) => {
    const s = await scope(req, false, false)
    const mounts = allowedMounts(s.workspaceId)
    return { ...(await store.repositories.list(s, mounts)), mounts: localMounts(s.workspaceId) }
  })
  app.get(base + '/projects', async (req) => {
    const s = await scope(req)
    const catalog = await store.repositories.list(s, [])
    return { items: catalog.projects, nextCursor: null }
  })
  app.post(base + '/projects', async (req, reply) => {
    const s = await scope(req, true)
    const input = parse(contract.projectInput, req.body)
    return reply.code(201).send(await store.repositories.project(s, input.name))
  })
  app.post(base + '/repositories', async (req, reply) => {
    const s = await scope(req, true)
    const key = parse(z.string().uuid(), req.headers['idempotency-key'])
    const input = parse(contract.connectInput, req.body)
    if (!localMounts(s.workspaceId).includes(input.mountKey) || /^gh-\d+-[a-f0-9]{12}$/.test(input.mountKey))
      throw new Problem(403, 'POLICY_DENIED')
    const job = await store.repositories.connect(s, input, key)
    return reply
      .header(
        'Location',
        '/api/v1/workspaces/' + s.workspaceId + '/repositories/' + job.repoId + '/tasks/' + job.taskId,
      )
      .code(202)
      .send(job)
  })
  app.get(base + '/repositories/:repoId', async (req, reply) => {
    const s = await scope(req)
    const id = parse(z.object({ repoId: z.string().uuid() }), req.params).repoId
    const r = (await store.repositories.list(s, allowedMounts(s.workspaceId))).items.find(
      (item) => item.id === id,
    )
    if (!r) throw new Problem(404, 'NOT_FOUND')
    return reply.header('ETag', '"' + r.generation + '"').send(r)
  })
  const repoBase = base + '/repositories/:repoId'
  async function codeScope(req: FastifyRequest) {
    const member = await scope(req, true)
    const { repoId } = parse(contract.codeScope, req.params)
    return { ...member, repoId, keys: allowedMounts(member.workspaceId) }
  }
  app.get(repoBase + '/tasks/:taskId', async (req) => {
    const s = await scope(req, false, false)
    const ids = parse(contract.codeScope.extend({ taskId: z.string().uuid() }), req.params)
    return store.repositories.task(s, ids.repoId, ids.taskId, allowedMounts(s.workspaceId))
  })
  const code = store.repositories.code
  app.post(repoBase + '/indexes', async (req, reply) => {
    const s = await codeScope(req)
    const key = parse(z.string().uuid(), req.headers['idempotency-key'])
    const { ref, installation } = parse(contract.indexRequest, req.body)
    const job = await code.reindex(s, key, ref, installation)
    return reply
      .header(
        'Location',
        '/api/v1/workspaces/' + s.workspaceId + '/repositories/' + s.repoId + '/tasks/' + job.taskId,
      )
      .code(202)
      .send(job)
  })
  app.get(repoBase + '/snapshots', async (req) => code.history(await codeScope(req)))
  const snap = repoBase + '/snapshots/:snapshotId'
  app.get(snap + '/graph', async (req) =>
    code.graph(await codeScope(req), parse(contract.snapshotPath, req.params).snapshotId),
  )
  const ai = store.intelligence
  const permitted = (endpoint: string) => endpoints().some((e) => e.url === endpoint)
  app.get(base + '/models', async (req) => {
    const s = await scope(req, true)
    return { endpoints: endpoints(), items: await ai.models(s), bindings: await ai.bindings(s) }
  })
  const aiId = (req: FastifyRequest) => parse(contract.requestPath, req.params).id
  async function botScope(req: FastifyRequest) {
    const member = await scope(req, true)
    return { ...member, keys: allowedMounts(member.workspaceId) }
  }
  app.get(base + '/bots', async (req) => ({
    items: await ai.robots(await botScope(req)),
    platformWrites: false,
  }))
  app.get(base + '/bots/:id/history', async (req) => ({
    items: await ai.botHistory(await botScope(req), aiId(req)),
  }))
  app.post(base + '/bots', async (req, reply) => {
    const s = await botScope(req),
      input = parse(contract.botConfig, req.body)
    if (input.mode !== 'observe') throw new Problem(422, 'BOT_OBSERVE_FIRST')
    return reply.code(201).send(await ai.saveRobot(s, input, permitted))
  })
  app.patch(base + '/bots/:id', async (req) => {
    const s = await botScope(req),
      { version, ...input } = parse(contract.botUpdate, req.body)
    return ai.saveRobot(s, input, permitted, { id: aiId(req), version })
  })
  const gh = githubSettings(origin)
  app.get(base + '/github', async (req) => {
    const s = await botScope(req)
    return {
      targets: githubRepositories(s.workspaceId),
      app: gh.configured,
      webhook: gh.webhook,
      callback: gh.callback,
      installUrl: gh.installUrl,
      ...(await store.github.dashboard(s, s.keys)),
    }
  })
  app.post(base + '/github/connect', async (req, reply) => {
    const s = await botScope(req),
      key = parse(z.string().uuid(), req.headers['idempotency-key'])
    const data = parse(contract.githubConnect, req.body)
    const remote = githubRepositories(s.workspaceId).find((r) => r.remoteId === data.remoteId)
    if (!remote) throw new Problem(403, 'SOURCE_DENIED')
    const job = await store.repositories.connect(
      s,
      { mountKey: remote.mountKey, ref: data.ref, projectId: data.projectId, github: remote },
      key,
    )
    return reply.code(202).send(job)
  })
  app.post(repoBase + '/github/issues/sync', async (req, reply) => {
    const s = await codeScope(req),
      key = parse(z.string().uuid(), req.headers['idempotency-key'])
    const input = parse(contract.issueSync, req.body)
    return reply
      .code(202)
      .send(await store.github.enqueue(s, s.repoId, s.keys, key, input.access === 'installation'))
  })
  app.get(repoBase + '/github/issues', async (req) => {
    const s = await codeScope(req)
    return { items: await store.github.issues(s, s.repoId, s.keys) }
  })
  app.get(repoBase + '/github/issues/:number', async (req) => {
    const s = await codeScope(req),
      n = parse(z.object({ number: z.coerce.number().int().min(1).max(2147483647) }), req.params)
    return (await store.github.issues(s, s.repoId, s.keys, n.number))[0]
  })
  app.post(repoBase + '/github/pulls/sync', async (req, reply) => {
    const s = await codeScope(req),
      key = parse(z.string().uuid(), req.headers['idempotency-key'])
    const input = parse(contract.prSync, req.body)
    return reply
      .code(202)
      .send(
        await store.github.enqueue(
          s,
          s.repoId,
          s.keys,
          key,
          input.access === 'installation',
          'pulls',
        ),
      )
  })
  app.get(repoBase + '/github/pulls', async (req) => store.pulls.list(await codeScope(req)))
  const pullPath = repoBase + '/github/pulls/:number'
  const pullId = (req: FastifyRequest) => {
    const input = parse(z.object({ number: z.coerce.number().int().min(1).max(2147483647) }), req.params)
    return input.number
  }
  app.get(pullPath, async (req) => store.pulls.detail(await codeScope(req), pullId(req)))
  app.post(pullPath + '/reviews/estimate', async (req) => {
    const s = await codeScope(req),
      input = parse(contract.prEstimate, req.body)
    return store.pulls.preview(
      s,
      pullId(req),
      { modelId: input.modelId, issueNumber: input.issueNumber, focus: input.focus ?? '' },
      permitted,
      (data, m) => {
        let fit: ReturnType<typeof fitPrEvidence>
        try {
          fit = fitPrEvidence(data)
        } catch (e) {
          if (e instanceof Error && e.message === 'CONTEXT_LIMIT')
            throw new Problem(422, 'CONTEXT_LIMIT')
          throw e
        }
        const size = estimateTokens(prPrompt(fit.context, fit.evidence), prReviewSystem())
        if (size.ceiling > prMaxPromptBytes) throw new Problem(422, 'CONTEXT_LIMIT')
        return {
          context: fit.context,
          evidence: fit.evidence,
          estimate: size.estimate,
          ceiling: size.ceiling,
          reserved: cost(size.ceiling, prOutputLimit, m),
        }
      },
    )
  })
  app.post(pullPath + '/reviews/:id/confirm', async (req, reply) => {
    const s = await codeScope(req)
    const params = parse(
      z.object({
        number: z.coerce.number().int().min(1).max(2147483647),
        id: z.string().uuid(),
      }),
      req.params,
    )
    parse(contract.prConfirm, req.body)
    const key = parse(z.string().uuid(), req.headers['idempotency-key'])
    const review = await store.pulls.confirm(s, params.number, params.id, key, permitted)
    return reply.code(202).send(review)
  })
  app.get(repoBase + '/issues/cases', async (req) => ({
    items: await store.cases.list(await codeScope(req)),
    reviewers: await store.cases.reviewers(await codeScope(req)),
    writes: process.env.MEROWL_GITHUB_ALLOW_ISSUE_WRITES === '1',
  }))
  app.post(repoBase + '/issues/cases/:id', async (req) =>
    store.cases.change(await codeScope(req), aiId(req), parse(contract.decideIssue, req.body)),
  )
  const githubPath = base + '/bots/:id/github'
  app.get(base + '/bot-templates', async (req) => ({ items: await ai.templates(await botScope(req)) }))
  app.post(base + '/bot-templates/validate', async (req) => {
    await botScope(req)
    return parse(contract.templateInput, req.body)
  })
  app.post(base + '/bot-templates', async (req) => {
    const s = await botScope(req),
      d = parse(contract.namedTemplate, req.body)
    return ai.saveTemplate(s, d.name, d.body)
  })
  app.delete(base + '/bot-templates/:id', async (req, reply) => {
    await ai.removeTemplate(await botScope(req), aiId(req))
    return reply.code(204).send()
  })
  app.get(base + '/bots/:id/activity', async (req) => ai.activity(await botScope(req), aiId(req)))
  app.post(base + '/bots/:id/simulate', async (req) => {
    const s = await botScope(req),
      sample = parse(contract.sampleInput, req.body)
    return ai.simulate(s, aiId(req), sample, (c) =>
      eventPlan(contract.botConfig.parse({ ...asObject(c), repoIds: [] }), sample),
    )
  })
  function asObject(value: unknown) {
    return z.record(z.string(), z.unknown()).parse(value)
  }
  app.get(githubPath, async (req) => {
    const s = await botScope(req)
    return {
      configured: gh.configured,
      webhook: gh.webhook,
      callback: gh.callback,
      installUrl: gh.installUrl,
      grants: await ai.grants(s, aiId(req)),
    }
  })
  app.post(githubPath + '/start', async (req, reply) => {
    const s = await botScope(req),
      target = parse(contract.githubTarget, req.body)
    limit(reply, 'github:' + s.userId, 10)
    if (!gh.configured) throw new Problem(409, 'GITHUB_UNCONFIGURED')
    const state = opaqueToken()
    const url = await authorize(gh, state)
    await ai.startGrant(s, aiId(req), target, gh.appId, digest(state), token(req)!)
    return { url }
  })
  app.delete(githubPath + '/:grantId', async (req, reply) => {
    await ai.detachGrant(
      await botScope(req),
      aiId(req),
      parse(z.object({ grantId: z.string().uuid() }), req.params).grantId,
    )
    return reply.code(204).send()
  })
  app.get('/github/callback', async (req, reply) => {
    reply.header('Referrer-Policy', 'no-referrer')
    const session = await requireSession(req)
    if (!gh.configured) throw new Problem(409, 'GITHUB_UNCONFIGURED')
    const q = parse(
      z.object({
        state: z.string().regex(/^[a-zA-Z0-9_-]{43}$/),
        code: z.string().min(1).max(512).optional(),
      }),
      req.query,
    )
    const auth = await ai.consumeGrant(digest(q.state), token(req)!, session.userId, gh.appId)
    let result = 'denied'
    if (q.code) {
      try {
        const verified = await verifyInstallation(gh, q.state, q.code, auth)
        if (!(await store.session(token(req)!, false))) throw Error('SESSION')
        await ai.finishGrant({ ...auth, keys: allowedMounts(auth.workspaceId) }, verified)
        result = 'verified'
      } catch {
        result = 'failed'
      }
    }
    return reply
      .code(303)
      .header('Location', origin + '/?space=' + auth.workspaceId + '#bots/' + auth.botId + '/' + result)
      .send()
  })
  app.register(async (child) => {
    child.removeContentTypeParser('application/json')
    child.addContentTypeParser('application/json', { parseAs: 'buffer' }, (_req, body, done) =>
      done(null, body),
    )
    child.post('/github/webhook', async (req, reply) => {
      if (!Buffer.isBuffer(req.body) || !(await signed(gh, req.body, req.headers['x-hub-signature-256'])))
        throw new Problem(403, 'SIGNATURE_DENIED')
      const type = parse(z.string().max(80), req.headers['x-github-event'])
      const delivery = parse(z.string().uuid(), req.headers['x-github-delivery'])
      if (
        type === 'ping' ||
        !['issues', 'issue_comment', 'pull_request', 'installation', 'installation_repositories'].includes(
          type,
        )
      )
        return reply.code(204).send()
      let data
      try {
        data = githubEvent(type, req.body)
      } catch {
        throw new Problem(400, 'MALFORMED_REQUEST')
      }
      if (data?.kind === 'revoke') await ai.revokeInstallation(gh.appId, data.installation, data.ids)
      if (data?.kind === 'event')
        await ai.delivery({ ...data, appId: gh.appId, event: data.sample.event, delivery }, allowedMounts)
      return reply.code(204).send()
    })
  })

  async function encrypt(value: string, space: string, id: string) {
    try {
      return await seal(value, space + ':' + id)
    } catch {
      throw new Problem(503, 'KEY_UNAVAILABLE')
    }
  }
  app.get(base + '/ai/policy', async (req) => ai.policy(await scope(req, true)))
  app.post(base + '/ai/credentials', async (req, reply) => {
    const s = await scope(req, true),
      d = parse(contract.credentialInput, req.body),
      id = randomUUID()
    if (!permitted(d.endpoint)) throw new Problem(403, 'POLICY_DENIED')
    const result = await ai.addCredential(s, {
      id,
      name: d.name,
      endpoint: d.endpoint,
      secret: await encrypt(d.key, s.workspaceId, id),
    })
    return reply.code(201).send(result)
  })
  app.patch(base + '/ai/credentials/:id', async (req, reply) => {
    const s = await scope(req, true),
      d = parse(contract.credentialPatch, req.body),
      id = aiId(req)
    await ai.changeCredential(
      s,
      id,
      d.version,
      'key' in d ? { secret: await encrypt(d.key, s.workspaceId, id) } : { enabled: d.enabled },
    )
    return reply.code(204).send()
  })
  app.post(base + '/ai/routes', async (req, reply) => {
    const s = await scope(req, true)
    await ai.bind({ ...s, keys: allowedMounts(s.workspaceId) }, parse(contract.routeInput, req.body))
    return reply.code(204).send()
  })
  app.post(base + '/ai/limits', async (req, reply) => {
    const s = await scope(req, true)
    await ai.cap({ ...s, keys: allowedMounts(s.workspaceId) }, parse(contract.capInput, req.body))
    return reply.code(204).send()
  })
  app.post(base + '/ai/attempts/:id/reconcile', async (req, reply) => {
    await ai.reconcile(await scope(req, true), aiId(req), parse(contract.settleInput, req.body).cost)
    return reply.code(204).send()
  })
  app.post(base + '/models/discover', async (req) => {
    const s = await scope(req, true)
    const { endpoint, key, credentialId } = parse(contract.discoverInput, req.body)
    if (!permitted(endpoint)) throw new Problem(403, 'POLICY_DENIED')
    try {
      const value = credentialId
        ? await unseal(
            await ai.credentialSecret(s, credentialId, endpoint),
            s.workspaceId + ':' + credentialId,
          )
        : key
      return { items: await gateway(endpoint, value).list() }
    } catch {
      throw new Problem(503, 'MODEL_UNAVAILABLE')
    }
  })
  app.post(base + '/models', async (req, reply) => {
    const s = await scope(req, true)
    const input = parse(contract.saveModel, req.body)
    if (!permitted(input.endpoint)) throw new Problem(403, 'POLICY_DENIED')
    const id = randomUUID()
    let secret = null
    if (input.key) {
      try {
        secret = await seal(input.key, s.workspaceId + ':' + id)
      } catch {
        throw new Problem(503, 'KEY_UNAVAILABLE')
      }
    }
    const row = await ai.add(s, {
      id,
      credentialId: input.credentialId,
      endpoint: input.endpoint,
      model: input.model,
      secret,
      enabled: true,
      input: String(input.input),
      output: String(input.output),
      budget: String(input.budget),
    })
    return reply.code(201).send(row)
  })
  app.patch(base + '/models/:modelId', async (req, reply) => {
    const s = await scope(req, true)
    const value = parse(contract.modelChange, req.body)
    const { modelId } = parse(contract.modelId, req.params)
    if ('budget' in value) await ai.adjust(s, modelId, value.budget, value.previousBudget)
    else await ai.change(s, modelId, value.enabled)
    return reply.code(204).send()
  })
  app.delete(base + '/models/:modelId', async (req, reply) => {
    await ai.change(await scope(req, true), parse(contract.modelId, req.params).modelId)
    return reply.code(204).send()
  })
  const ask = snap + '/questions'
  async function askScope(req: FastifyRequest) {
    return { ...(await codeScope(req)), snapshotId: parse(contract.snapshotPath, req.params).snapshotId }
  }
  app.post(snap + '/knowledge/search', async (req) =>
    ai.searchKnowledge(await askScope(req), parse(contract.knowledgeSearch, req.body).query),
  )
  app.get(snap + '/knowledge', async (req) => ai.library(await askScope(req)))
  app.post(snap + '/knowledge', async (req) =>
    ai.maintain(await askScope(req), parse(contract.knowledgeInput, req.body)),
  )
  const materials = snap + '/materials',
    batches = snap + '/batches'
  const itemId = (req: FastifyRequest) => parse(contract.requestPath, req.params).id
  app.get(materials, async (req) => ({ items: await ai.materials(await askScope(req)) }))
  app.get(materials + '/:id', async (req) => ai.material(await askScope(req), itemId(req)))
  app.post(materials, async (req) => {
    const s = await askScope(req),
      data = parse(contract.materialInput, req.body)
    return ai.addMaterial(s, data, digest(data.content))
  })
  app.get(batches, async (req) => ({ items: await ai.batches(await askScope(req)) }))
  app.get(batches + '/:id', async (req) => ai.batch(await askScope(req), itemId(req)))
  app.post(batches + '/estimate', async (req) =>
    ai.plan(await askScope(req), parse(contract.batchInput, req.body), (m, snippet) => {
      if (!permitted(m.endpoint)) throw new Problem(403, 'POLICY_DENIED')
      const [proof] = evidence([snippet])
      if (!proof) throw new Problem(422, 'NO_EVIDENCE')
      const size = estimateTokens(knowledgePrompt(batchQuestion, [proof], []), extractSystem)
      if (size.ceiling > maxPromptBytes) throw new Problem(422, 'NO_EVIDENCE')
      return { proof, ...size, reserved: cost(size.ceiling, maxOutput, m) }
    }),
  )
  app.post(batches + '/:id/control', async (req) =>
    ai.control(await askScope(req), itemId(req), parse(contract.batchControl, req.body), permitted),
  )
  app.post(batches + '/:id/review', async (req) =>
    ai.reviewBatch(await askScope(req), itemId(req), parse(contract.batchReview, req.body)),
  )
  const analyses = snap + '/analyses'
  const investigation = analyses + '/:id'
  const runId = (req: FastifyRequest) => parse(contract.requestPath, req.params).id
  app.post(analyses + '/estimate', async (req) => {
    const s = await askScope(req),
      input = parse(contract.issueInput, req.body)
    return ai.preview(s, input, keywords(input.question), (m, rows, knowledge, reviewer) => {
      const endpoint = endpoints().find((e) => e.url === m.endpoint)
      if (!endpoint || (!endpoint.local && input.automatic)) throw new Problem(403, 'POLICY_DENIED')
      if (reviewer) {
        const reviewEndpoint = endpoints().find((e) => e.url === reviewer.endpoint)
        if (!reviewEndpoint || (!reviewEndpoint.local && input.automatic))
          throw new Problem(403, 'POLICY_DENIED')
      }
      const items = evidence(rows)
      // 确认页只显示实际将发给模型的片段。
      while (
        knowledge.length &&
        Buffer.byteLength(analysisPrompt(input.question, items.slice(0, 1), undefined, knowledge)) >
          maxPromptBytes - 2300
      )
        knowledge.pop()
      while (
        items.length &&
        Buffer.byteLength(analysisPrompt(input.question, items, undefined, knowledge)) > maxPromptBytes - 1600
      )
        items.pop()
      if (input.fileId && !items.length) throw new Problem(422, 'NO_EVIDENCE')
      const measure = () => phaseQuote('plan', input.question, items, m, undefined, knowledge)
      let quote
      for (;;) {
        try {
          quote = measure()
          break
        } catch (e) {
          if (!(e instanceof Error) || e.message !== 'CONTEXT_LIMIT') throw e
          if (items.length > 1) items.pop()
          else if (knowledge.length) knowledge.pop()
          else throw new Problem(422, 'CONTEXT_LIMIT')
        }
      }
      const limitRates =
        reviewer && reviewer.input !== undefined && reviewer.output !== undefined
          ? { input: reviewer.input, output: reviewer.output }
          : m
      return {
        ...quote,
        context: {
          knowledge,
          automatic: input.automatic,
          model: m.model,
          endpoint: m.endpoint,
          limit: totalLimit(quote.reserved, limitRates),
        },
      }
    })
  })
  app.get(analyses, async (req) => ({ items: await ai.investigations(await askScope(req)) }))
  app.get(investigation, async (req) => ai.investigation(await askScope(req), runId(req)))
  app.post(investigation + '/confirm', async (req, reply) => {
    const s = await askScope(req),
      id = runId(req)
    const input = parse(contract.approveQuestion.extend({ roundId: z.string().uuid() }), req.body)
    const key = parse(z.string().uuid(), req.headers['idempotency-key'])
    await ai.approve(s, input.roundId, key, permitted, id)
    return reply.header('Location', req.url.split('/confirm')[0]!).code(202).send({ id })
  })
  app.post(investigation + '/feedback', async (req, reply) => {
    const s = await askScope(req)
    return reply.code(201).send(await ai.review(s, runId(req), parse(contract.reviewInput, req.body)))
  })
  app.post(investigation + '/export', async (req, reply) => {
    const s = await askScope(req),
      id = runId(req)
    const { version } = parse(z.strictObject({ version: z.number().int().positive() }), req.body)
    const report = await ai.investigation(s, id, version)
    const archive = handoff(report, s.workspaceId, s.repoId, s.snapshotId)
    return reply
      .type('application/zip')
      .header('Content-Disposition', 'attachment; filename="merowl-' + id + '-v' + version + '.zip"')
      .send(archive)
  })
  app.post(ask + '/estimate', async (req) => {
    const s = await askScope(req),
      input = parse(contract.promptInput, req.body)
    return ai.preview(
      s,
      input,
      input.mode === 'extract' ? [] : keywords(input.question),
      (m, rows, knowledge) => {
        if (!permitted(m.endpoint)) throw new Problem(403, 'POLICY_DENIED')
        const items = evidence(rows)
        if (input.mode) {
          const mode = input.mode
          const system = botSystem(mode === 'extract' ? extractSystem : knowledgeSystem, m.bot)
          const measure = () => estimateTokens(knowledgePrompt(input.question, items, knowledge), system)
          while (measure().ceiling > maxPromptBytes && items.length > (input.fileId ? 1 : 0)) items.pop()
          while (measure().ceiling > maxPromptBytes && knowledge.length) knowledge.pop()
          const size = measure()
          if (size.ceiling > maxPromptBytes || (!items.length && !knowledge.length))
            throw new Problem(422, 'NO_EVIDENCE')
          const reserved = cost(size.ceiling, maxOutput, m)
          return {
            ...size,
            reserved,
            evidence: items,
            context: {
              mode,
              knowledge,
              automatic: false,
              model: m.model,
              endpoint: m.endpoint,
              limit: reserved,
            },
          }
        }
        const size = estimateTokens(prompt(input.question, items), botSystem(systemPrompt, m.bot))
        if (m.bot && size.ceiling > maxPromptBytes) throw new Problem(422, 'CONTEXT_LIMIT')
        return { ...size, reserved: cost(size.ceiling, maxOutput, m), evidence: items }
      },
    )
  })
  app.post(ask + '/:id/confirm', async (req, reply) => {
    const s = await askScope(req)
    const id = parse(contract.requestPath, req.params).id
    parse(contract.approveQuestion, req.body)
    await ai.approve(s, id, parse(z.string().uuid(), req.headers['idempotency-key']), permitted)
    return reply.header('Location', req.url.split('/confirm')[0]!).code(202).send({ id })
  })
  app.get(ask, async (req) => ({ items: await ai.recent(await askScope(req)) }))
  app.get(ask + '/:id', async (req) =>
    ai.answer(await askScope(req), parse(contract.requestPath, req.params).id),
  )
  app.get(snap + '/tree', async (req) => ({
    items: await code.tree(await codeScope(req), parse(contract.snapshotPath, req.params).snapshotId),
  }))
  app.post(snap + '/search', async (req) => {
    const s = await codeScope(req)
    const { query, kind } = parse(contract.findCode, req.body)
    return code.search(s, parse(contract.snapshotPath, req.params).snapshotId, query, kind)
  })
  app.get(snap + '/files/:fileId', async (req) => {
    const s = await codeScope(req)
    const { snapshotId, fileId } = parse(contract.filePath, req.params)
    return code.file(s, snapshotId, fileId)
  })
  app.post(snap + '/files/:fileId/evidence', async (req) => {
    const s = await codeScope(req)
    const { workspaceId, repoId, snapshotId, fileId } = parse(contract.filePath, req.params)
    const { startLine, endLine } = parse(contract.rangeInput, req.body)
    const row = await code.file(s, snapshotId, fileId)
    if (row.content === null) throw new Problem(422, 'SOURCE_UNAVAILABLE')
    const lines = row.content.split('\n')
    if (row.content.endsWith('\n')) lines.pop()
    if (endLine > lines.length || !row.content) throw new Problem(422, 'INVALID_RANGE')
    const excerpt = lines.slice(startLine - 1, endLine).join('\n')
    if (Buffer.byteLength(excerpt) > 16384) throw new Problem(422, 'INVALID_RANGE')
    return {
      workspaceId,
      repoId,
      snapshotId,
      fileId,
      commit: row.commit,
      path: row.path,
      oid: row.oid,
      startLine,
      endLine,
      digest: digest(excerpt),
      excerpt,
    } satisfies contract.Evidence
  })
  app.delete(base + '/repositories/:repoId', async (req, reply) => {
    const s = await scope(req, true)
    const id = parse(z.object({ repoId: z.string().uuid() }), req.params).repoId
    const match = req.headers['if-match']
    if (!match) throw new Problem(428, 'PRECONDITION_REQUIRED')
    if (!/^"[0-9]+"$/.test(match)) throw new Problem(412, 'VERSION_MISMATCH')
    await store.repositories.unlink(s, id, Number(match.slice(1, -1)))
    return reply.code(204).send()
  })
  app.get('/system/diagnostics', async (req) => {
    if (!(await requireSession(req)).systemAdmin) throw new Problem(403, 'FORBIDDEN')
    let redis = 'unconfigured',
      worker = 'unknown'
    if (process.env.REDIS_HOST) {
      const queue = new Queue('merowl-probe', {
        connection: {
          host: process.env.REDIS_HOST,
          port: Number(process.env.REDIS_PORT ?? 6379),
          password: process.env.REDIS_PASSWORD || undefined,
          connectTimeout: 1800,
          retryStrategy: () => null,
          maxRetriesPerRequest: 1,
        },
      })
      queue.on('error', () => {
        redis = 'unavailable'
      })
      try {
        await queue.getJobCounts('active')
        redis = 'ok'
        worker = (await queue.getWorkers()).length ? 'ok' : 'unavailable'
      } catch {
        if (redis !== 'ok') redis = 'unavailable'
      } finally {
        await queue.close().catch(() => undefined)
      }
    }
    return {
      checks: [
        { name: 'api', status: 'ok' },
        { name: 'postgres', status: 'ok' },
        { name: 'redis', status: redis },
        { name: 'worker', status: worker },
        { name: 'model', status: (await ai.configured()) ? 'unknown' : 'unconfigured' },
      ],
    }
  })
}
