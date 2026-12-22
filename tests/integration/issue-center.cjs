const assert = require('node:assert/strict')
const { randomUUID, randomBytes } = require('node:crypto')
const { mkdtempSync, writeFileSync, unlinkSync, rmdirSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
module.exports = async ({ client, call, get, base, repoId, session, store, remote, indexed, headers }) => {
  const original = process.env.MEROWL_AI_ENDPOINTS
  const originalKey = process.env.MEROWL_AI_KEY_FILE
  const keyDir = mkdtempSync(join(tmpdir(), 'merowl-review-')),
    keyFile = join(keyDir, 'ai-key')
  writeFileSync(keyFile, randomBytes(32).toString('hex'), { mode: 0o600 })
  process.env.MEROWL_AI_KEY_FILE = keyFile
  const endpoint = 'http://127.0.0.1:11434/v1'
  process.env.MEROWL_AI_ENDPOINTS = endpoint
  try {
    const root = base + '/repositories/' + repoId
    const post = (path, body, h) => call('POST', root + path, body, session, h)
    const read = async (path) => (await get(root + path, session)).json()
    const index = await post('/indexes', { ref: 'main', includeSource: true }, headers())
    assert.equal(index.statusCode, 202, index.body)
    const claim = await store.repositories.claim(index.json().taskId)
    assert.ok(await store.repositories.finish(claim, indexed))
    const snapshot = (await read('/snapshots')).current
    const path = '/snapshots/' + snapshot + '/analyses'
    const model = await call(
      'POST',
      base + '/models',
      { endpoint, model: 'issue-fixture', input: 1, output: 1, budget: 10 },
      session,
    )
    assert.equal(model.statusCode, 201, model.body)
    const issue = { number: 2, updatedAt: (await read('/github/issues/2')).updatedAt }
    const quote = () =>
      post(path + '/estimate', { question: 'read 返回错误，请定位原因', modelId: model.json().id, issue })
    assert.equal((await quote()).statusCode, 409)
    await client.query("update github_issues set state='open' where repo_id=$1", [repoId])
    const review = await call(
      'POST',
      base + '/models',
      { endpoint, model: 'independent-fixture', input: 0, output: 0, budget: 0 },
      session,
    )
    assert.equal(review.statusCode, 201, review.body)
    const route = async (id) =>
      client.query(
        "INSERT INTO ai_routes(workspace_id,repo_id,task,model_id) SELECT workspace_id,id,'issue_review',$2 FROM repositories WHERE id=$1 ON CONFLICT(workspace_id,repo_id,task) DO UPDATE SET version=ai_routes.version+1,model_id=$2",
        [repoId, id],
      )
    await route(model.json().id)
    assert.equal((await quote()).statusCode, 409)
    await route(review.json().id)
    const free = await quote()
    assert.equal(free.statusCode, 200, free.body)
    assert.equal(free.json().context.reviewer.model, 'independent-fixture')
    assert.equal(Number(free.json().context.reviewer.input), 0)
    const priced = await call(
      'POST',
      base + '/models',
      {
        endpoint,
        model: 'priced-review-fixture',
        input: 2,
        output: 3,
        budget: 10,
        key: 'fixture-review-key',
      },
      session,
    )
    assert.equal(priced.statusCode, 201, priced.body)
    await route(priced.json().id)
    const pricedQuote = await quote()
    assert.equal(pricedQuote.statusCode, 200, pricedQuote.body)
    assert.equal(Number(pricedQuote.json().context.reviewer.input), 2)
    assert.equal(Number(pricedQuote.json().context.reviewer.output), 3)
    assert.ok(Number(pricedQuote.json().context.limit) > Number(pricedQuote.json().reserved))
    const listed = await (await get(base + '/models', session)).json()
    const credentialId = listed.items.find((m) => m.id === priced.json().id)?.credentialId
    assert.ok(credentialId)
    const disabled = await call(
      'PATCH',
      base + '/ai/credentials/' + credentialId,
      { version: 1, enabled: false },
      session,
    )
    assert.equal(disabled.statusCode, 204, disabled.body)
    assert.equal((await quote()).statusCode, 409)
    await route(review.json().id)
    const extra = await call(
      'POST',
      base + '/models',
      { endpoint, model: 'planner-fixture', input: 0, output: 0, budget: 0 },
      session,
    )
    assert.equal(extra.statusCode, 201)
    const adaptive = await post(path + '/estimate', {
      question: 'read 检查未知的调用位置',
      issue,
      modelId: extra.json().id,
      automatic: true,
    })
    assert.equal(adaptive.statusCode, 200, adaptive.body)
    const plan = adaptive.json()
    assert.ok(plan.context.adaptive)
    const confirmRound = (id) =>
      post(path + '/' + plan.analysisId + '/confirm', { roundId: id, confirmed: true }, headers())
    const claimRound = (id) =>
      store.intelligence.claim(
        id,
        () => [remote.mountKey],
        () => true,
      )
    const finishRound = (id, next) =>
      store.intelligence.finish(id, { answer: '检查', input: 8, output: 2, cost: '0', next }, 'sending')
    assert.equal((await confirmRound(plan.id)).statusCode, 202)
    const initial = await claimRound(plan.id)
    const middle = {
      id: randomUUID(),
      refine: true,
      evidence: initial.evidence,
      context: initial.context,
      estimate: 1,
      ceiling: 2,
      reserved: '0',
    }
    await finishRound(plan.id, middle)
    assert.equal((await confirmRound(middle.id)).statusCode, 202)
    const second = await claimRound(middle.id)
    assert.equal(second.phase, 'refine')
    assert.equal(second.modelId, extra.json().id)
    const final = {
      ...middle,
      id: randomUUID(),
      refine: false,
      context: { ...initial.context, model: 'independent-fixture' },
    }
    await finishRound(middle.id, final)
    const history = await read(path + '/' + plan.analysisId)
    assert.deepEqual(
      history.rounds.map((x) => x.phase),
      ['plan', 'refine', 'report'],
    )
    assert.equal(history.rounds[2].modelId, review.json().id)
    await route(null)
    assert.equal((await confirmRound(final.id)).statusCode, 409)
    await route(review.json().id)
    assert.equal((await confirmRound(final.id)).statusCode, 409)
    const preview = await quote()
    assert.equal(preview.statusCode, 200, preview.body)
    const a = preview.json()
    assert.equal(a.context.adaptive, false)
    assert.equal(a.evidence[0].path, 'src/demo.ts')
    assert.equal(a.evidence[0].endLine, 15)
    assert.match(a.evidence[0].excerpt, /return 1/)
    assert.ok(!a.evidence[0].excerpt.includes('unrelated'))
    const start = async (round) => {
      const confirmed = await post(
        path + '/' + a.analysisId + '/confirm',
        { roundId: round.id, confirmed: true },
        headers(),
      )
      assert.equal(confirmed.statusCode, 202, confirmed.body)
      return store.intelligence.claim(
        round.id,
        () => [remote.mountKey],
        () => true,
      )
    }
    const job = await start(a)
    const bill = { answer: '分析', cost: '0.0001', input: 10, output: 2 }
    const id = randomUUID()
    await store.intelligence.finish(
      a.id,
      {
        ...bill,
        next: {
          id,
          evidence: a.evidence,
          context: { ...job.context, model: 'independent-fixture' },
          estimate: 1,
          ceiling: 2,
          reserved: '0',
        },
      },
      'sending',
    )
    const reviewing = await start({ id })
    assert.equal(reviewing.modelId, review.json().id)
    assert.equal(reviewing.context.reviewer.primary, model.json().id)
    const data = { kind: 'bug', priority: 'P2', labels: ['bug'], reply: '谢谢反馈，我们会继续核实。' }
    await store.intelligence.finish(id, { ...bill, cost: '0', result: { triage: data } }, 'sending')
    const cases = async () => (await read('/issues/cases')).items
    const [draft] = await cases()
    assert.equal(draft.status, 'draft')
    const act = (body) => post('/issues/cases/' + draft.id, body)
    const submit = { ...data, action: 'submit', version: 1 }
    assert.equal((await act({ ...submit, reply: '@owner' })).statusCode, 422)
    assert.equal((await act({ ...submit, reviewer: randomUUID() })).statusCode, 422)
    const reviewer = randomUUID()
    const workspaceId = (await client.query('SELECT workspace_id FROM issue_cases WHERE id=$1', [draft.id]))
      .rows[0].workspace_id
    await client.query("INSERT INTO users(id,login,password_hash) VALUES($1,'issue-test-admin','fixture')", [
      reviewer,
    ])
    await client.query("INSERT INTO members(workspace_id,user_id,role) VALUES($1,$2,'admin')", [
      workspaceId,
      reviewer,
    ])
    const delegate = { workspaceId, userId: reviewer, repoId, keys: [remote.mountKey] }
    assert.equal((await store.cases.list(delegate)).length, 0)
    assert.equal((await act({ ...submit, reviewer })).statusCode, 200)
    assert.ok((await store.cases.list(delegate))[0].assigned)
    const decision = { action: 'approve', version: 2, note: '核对完成' }
    assert.equal((await act(decision)).statusCode, 403)
    const approve = () => store.cases.change(delegate, draft.id, decision)
    await client.query('UPDATE members SET revoked_at=now() WHERE user_id=$1', [reviewer])
    await assert.rejects(approve())
    await client.query('UPDATE members SET revoked_at=null WHERE user_id=$1', [reviewer])
    const pair = await Promise.allSettled([approve(), approve()])
    assert.equal(pair.filter((x) => x.status === 'fulfilled').length, 1)
    assert.equal((await store.cases.list(delegate)).length, 0)
    assert.equal((await cases())[0].decisions.length, 2)
    const publish = () => act({ action: 'publish', version: 3, confirmed: true })
    assert.equal((await publish()).statusCode, 409)
    const verified = () => act({ action: 'verify', version: 5, note: '已逐项核对标签与评论' })
    assert.equal((await verified()).statusCode, 409)
    await client.query("update issue_cases set status='unknown' where id=$1", [draft.id])
    await store.cases.complete(draft.id, 'blocked')
    assert.equal((await cases())[0].status, 'approved')
    await client.query("update issue_cases set status='unknown' where id=$1", [draft.id])
    await store.cases.complete(draft.id, 'partial')
    assert.equal((await cases())[0].decisions[0].action, 'partial')
    assert.equal((await verified()).statusCode, 409)
    await client.query("update issue_cases set updated_at=now()-interval '11 minutes' where id=$1", [
      draft.id,
    ])
    await client.query("update github_issues set body='updated' where repo_id=$1", [repoId])
    assert.ok((await cases())[0].stale)
    assert.deepEqual(
      (await Promise.all([verified(), verified()])).map((x) => x.statusCode).sort(),
      [200, 409],
    )
    assert.equal((await cases())[0].status, 'published')
    assert.equal((await publish()).statusCode, 409)
  } finally {
    if (original === undefined) delete process.env.MEROWL_AI_ENDPOINTS
    else process.env.MEROWL_AI_ENDPOINTS = original
    if (originalKey === undefined) delete process.env.MEROWL_AI_KEY_FILE
    else process.env.MEROWL_AI_KEY_FILE = originalKey
    unlinkSync(keyFile)
    rmdirSync(keyDir)
  }
}
