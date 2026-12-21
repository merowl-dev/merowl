const { randomUUID, createHmac } = require('node:crypto')
const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
module.exports = async ({ call, get, root, session, bot, repoId, data, db }) => {
  const api = root + '/' + bot.id
  const post = (route, d) => call('POST', api + route, d, session)
  const rules = data.rules
  const sample = {
    event: 'issues.opened',
    title: '库存缺失',
    repoId,
    delivery: randomUUID(),
    version: bot.version,
    labels: ['bug'],
    branch: '',
    fromBot: false,
    draft: false,
  }
  const first = await post('/simulate', sample)
  assert.equal(first.statusCode, 200, first.body)
  assert.equal(first.json().matched, true)
  assert.equal(first.json().platformWrites, false)
  assert.equal((await post('/simulate', sample)).statusCode, 409)
  assert.equal(
    (await post('/simulate', { ...sample, repoId: randomUUID(), delivery: randomUUID() })).statusCode,
    409,
  )
  assert.equal(
    (await post('/simulate', { ...sample, labels: ['skip', 'bug'], delivery: randomUUID() })).json().matched,
    false,
  )
  const template = {
    format: 'merowl.bot/1',
    config: {
      avatar: 'owl',
      role: data.role,
      duties: data.duties,
      prompt: data.prompt,
      tone: data.tone,
      rules,
      ask: true,
      analysis: true,
      knowledge: false,
    },
  }
  const t = root.slice(0, -5) + '/bot-templates'
  assert.equal(
    (
      await call(
        'POST',
        t + '/validate',
        { ...template, config: { ...template.config, modelId: data.modelId } },
        session,
      )
    ).statusCode,
    422,
  )
  const added = await call('POST', t, { name: '示范', body: template }, session)
  assert.equal(added.statusCode, 200, added.body)
  assert.deepEqual((await get(t, session)).json().items[0].body, template)
  assert.equal((await call('DELETE', t + '/' + added.json().id, undefined, session)).statusCode, 204)
  const grant = async () => (await get(api + '/github', session)).json()
  assert.equal((await grant()).configured, true)
  const begin = async () => {
    const started = await post('/github/start', {
      version: 1,
      installation: '1122',
      fullName: 'example/demo',
      repoId,
    })
    assert.equal(started.statusCode, 200, started.body)
    const u = new URL(started.json().url)
    assert.equal(u.origin, 'https://github.com')
    assert.equal(u.searchParams.get('code_challenge_method'), 'S256')
    return 'github/callback?code=synthetic&state=' + u.searchParams.get('state')
  }
  const original = global.fetch
  let admin = false,
    valid = true
  global.fetch = async (url, opts) => {
    assert.equal(opts.redirect, 'error')
    const path = new URL(url).pathname
    const repo = { id: 222, full_name: 'example/demo', permissions: { admin } }
    if (path === '/login/oauth/access_token') return Response.json({ access_token: 'fixture' })
    if (path === '/user') return Response.json({ id: 21 })
    if (path === '/repos/example/demo') return Response.json(repo)
    if (path === '/user/installations')
      return Response.json({
        installations: [{ id: 1122, app_id: 123, suspended_at: null, permissions: { issues: 'read' } }],
      })
    if (path === '/user/installations/1122/repositories')
      return Response.json({ repositories: valid ? [repo] : [] })
    throw Error('Unexpected URL')
  }
  try {
    const denied = await begin()
    assert.equal((await get(denied, session)).statusCode, 303)
    assert.equal((await grant()).grants.length, 0)
    assert.equal((await get(denied, session)).statusCode, 403)
    admin = true
    valid = false
    await get(await begin(), session)
    assert.equal((await grant()).grants.length, 0)
    valid = true
    const complete = await get(await begin(), session)
    assert.ok(complete.headers.location?.endsWith('/verified'), complete.body)
    assert.equal((await grant()).grants.length, 1)
  } finally {
    global.fetch = original
  }
  const push = async (payload, type, delivery = randomUUID(), bad = false) => {
    const raw = JSON.stringify(payload)
    const sig = createHmac('sha256', readFileSync(process.env.MEROWL_GITHUB_WEBHOOK_SECRET_FILE, 'utf8'))
      .update(raw)
      .digest('hex')
    return call('POST', 'github/webhook', bad ? raw + ' ' : raw, null, {
      'content-type': 'application/json',
      origin: 'https://untrusted.invalid',
      'x-github-event': type,
      'x-github-delivery': delivery,
      'x-hub-signature-256': 'sha256=' + sig,
    })
  }
  const payload = {
    action: 'opened',
    issue: { number: 42, title: '库存问题', labels: [{ name: 'bug' }] },
    installation: { id: 1122 },
    repository: { id: 222, full_name: 'example/demo' },
    sender: { type: 'User' },
  }
  const delivery = randomUUID()
  assert.equal((await push(payload, 'issues', delivery, true)).statusCode, 403)
  const accepted = await push(payload, 'issues', delivery)
  assert.equal(accepted.statusCode, 204, accepted.body)
  assert.equal((await push(payload, 'issues', delivery)).statusCode, 204)
  await push({ ...payload, installation: { id: 333 } }, 'issues')
  const records = async () => (await get(api + '/activity', session)).json()
  assert.equal((await records()).events.filter((e) => e.kind === 'github').length, 0)
  const { runGithub } = require('../../apps/worker/dist/github-jobs.js')
  assert.equal(await runGithub(db.github), true)
  assert.equal(await runGithub(db.github), false)
  const log = await records()
  assert.equal(log.events.filter((e) => e.kind === 'github').length, 1)
  assert.equal(log.events.filter((e) => e.kind === 'simulation').length, 2)
  assert.equal(log.calls.length, 0)
  assert.ok(!JSON.stringify(log).includes('库存问题'))
  await push({ action: 'suspend', installation: { id: 1122 } }, 'installation')
  assert.equal((await grant()).grants.length, 0)
  await push(payload, 'issues')
  assert.equal((await records()).events.length, 3)
}
