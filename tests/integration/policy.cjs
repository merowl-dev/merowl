const assert = require('node:assert/strict')
const { randomUUID, randomBytes } = require('node:crypto')
const { mkdtempSync, writeFileSync, unlinkSync, rmdirSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
module.exports = async ({ get, call, path, base, session, data, fileId, db, client, confirm, keys }) => {
  const dir = mkdtempSync(join(tmpdir(), 'merowl-policy-')),
    file = join(dir, 'local-key')
  const saved = process.env.MEROWL_AI_KEY_FILE
  writeFileSync(file, randomBytes(32).toString('hex'), { mode: 0o600 })
  process.env.MEROWL_AI_KEY_FILE = file
  try {
    await require('./credential-upgrade.cjs')(client)
    const root = base.slice(0, -7) + '/ai'
    const repoId = path.split('/repositories/')[1].split('/')[0]
    const post = (route, input) => call('POST', root + route, input, session)
    const view = async () => {
      const res = await get(root + '/policy', session)
      assert.equal(res.statusCode, 200, res.body)
      return res.json()
    }
    const raw = randomUUID()
    const creds = []
    for (const name of ['测试甲', '测试乙']) {
      const r = await post('/credentials', { endpoint: data.endpoint, name, key: raw + creds.length })
      assert.equal(r.statusCode, 201, r.body)
      creds.push(r.json().id)
    }
    const secondEndpoint = 'http://127.0.0.1:11992/v1'
    process.env.MEROWL_AI_ENDPOINTS = data.endpoint + ',' + secondEndpoint
    assert.equal(
      (await call('POST', base, { ...data, endpoint: secondEndpoint, credentialId: creds[0] }, session))
        .statusCode,
      409,
    )
    const alternative = await call('POST', base, { ...data, endpoint: secondEndpoint }, session)
    assert.equal(alternative.statusCode, 201)
    assert.equal(
      (await call('DELETE', base + '/' + alternative.json().id, undefined, session)).statusCode,
      204,
    )
    const ids = []
    for (const credentialId of creds) {
      const r = await call('POST', base, { ...data, credentialId }, session)
      assert.equal(r.statusCode, 201, r.body)
      ids.push(r.json().id)
    }
    const [a, b] = ids
    const wrong = await call('POST', base, { ...data, credentialId: randomUUID() }, session)
    assert.equal(wrong.statusCode, 409)
    const ask = (modelId) =>
      call('POST', path + '/questions/estimate', { modelId, question: 'total 计算规则', fileId }, session)
    const bind = (task, modelId, version = 0) => post('/routes', { repoId, task, modelId, version })
    assert.equal((await bind('default', a)).statusCode, 204)
    assert.equal((await bind('analysis', b)).statusCode, 204)
    assert.equal((await bind('default', b)).statusCode, 409)
    assert.equal((await ask(b)).statusCode, 409)
    assert.equal(
      (await call('POST', path + '/analyses/estimate', { modelId: a, question: '问题排查', fileId }, session))
        .statusCode,
      409,
    )
    assert.equal(
      (await call('POST', path + '/analyses/estimate', { modelId: b, question: '问题排查', fileId }, session))
        .statusCode,
      200,
    )
    const old = (await ask(a)).json()
    const patch = (body) => call('PATCH', root + '/credentials/' + creds[0], body, session)
    assert.equal((await patch({ version: 1, key: raw })).statusCode, 204)
    assert.equal((await confirm(old)).statusCode, 409)
    const quote = (await ask(a)).json()
    assert.equal((await confirm(quote)).statusCode, 202)
    assert.equal((await patch({ version: 2, enabled: false })).statusCode, 204)
    await assert.rejects(
      db.intelligence.claim(quote.id, keys, () => true),
      (e) => e.code === 'MODEL_DISABLED',
    )
    await db.intelligence.finish(
      quote.id,
      { input: null, output: null, cost: '0', failure: 'CHECK_FAILED' },
      'reserved',
    )
    assert.equal((await ask(b)).statusCode, 409)
    assert.equal((await patch({ version: 3, enabled: true })).statusCode, 204)
    assert.equal((await bind('default', null, 1)).statusCode, 204)
    const limit = (scope, target, amount, version = 0) => post('/limits', { scope, target, amount, version })
    assert.equal((await limit('credential', creds[1], 0)).statusCode, 204)
    const qa = (await ask(a)).json(),
      qb = (await ask(b)).json()
    assert.equal((await confirm(qb)).statusCode, 429)
    assert.equal((await limit('credential', creds[1], null, 1)).statusCode, 204)
    assert.equal((await limit('task', 'batch', 0)).statusCode, 204)
    const quoteBatch = await call(
      'POST',
      path + '/batches/estimate',
      { modelId: a, items: [{ id: fileId, line: 1, material: false }] },
      session,
    )
    assert.equal(quoteBatch.statusCode, 200, quoteBatch.body)
    assert.equal(
      (
        await call(
          'POST',
          path + '/batches/' + quoteBatch.json().id + '/control',
          { action: 'start', version: 1, confirmed: true },
          session,
        )
      ).statusCode,
      429,
    )
    assert.equal((await limit('task', 'batch', null, 1)).statusCode, 204)
    const used = Number(
      (await client.query('SELECT coalesce(sum(cost),0) AS used FROM ai_attempts WHERE repo_id=$1', [repoId]))
        .rows[0].used,
    )
    const amount = Math.ceil((used + Number(qa.reserved)) * 10000) / 10000
    assert.equal((await limit('repo', repoId, amount)).statusCode, 204)
    const results = await Promise.all([confirm(qa), confirm(qb)])
    assert.deepEqual(results.map((x) => x.statusCode).sort(), [202, 429])
    const selected = results[0].statusCode === 202 ? qa : qb
    const run = await db.intelligence.claim(selected.id, keys, () => true)
    const { unseal } = require('../../packages/ai/dist/index.js')
    assert.equal(
      await unseal(run.secret, run.workspaceId + ':' + run.credentialId),
      run.credentialId === creds[0] ? raw : raw + '1',
    )
    await db.intelligence.finish(
      selected.id,
      { input: null, output: null, cost: null, failure: 'PROVIDER_UNKNOWN' },
      'sending',
    )
    const policy = await view()
    assert.ok(!JSON.stringify(policy).includes(raw) && !JSON.stringify(policy).includes(run.secret))
    assert.equal(policy.calls.find((r) => r.id === selected.id).status, 'unknown')
    assert.equal(policy.limits.find((l) => l.scope === 'repo').held, qa.reserved)
    assert.ok(policy.usage.some((u) => u.task === 'ask' && u.pending === 1))
    const settle = () => post('/attempts/' + selected.id + '/reconcile', { cost: '0.00001', confirmed: true })
    assert.deepEqual((await Promise.all([settle(), settle()])).map((x) => x.statusCode).sort(), [204, 409])
    const latest = await view()
    assert.equal(Number(latest.limits.find((l) => l.scope === 'repo').held), 0)
    assert.equal(latest.calls.find((x) => x.id === selected.id).reconciled, true)
    assert.equal((await limit('repo', repoId, null, 1)).statusCode, 204)
  } finally {
    if (saved === undefined) delete process.env.MEROWL_AI_KEY_FILE
    else process.env.MEROWL_AI_KEY_FILE = saved
    unlinkSync(file)
    rmdirSync(dir)
  }
}
