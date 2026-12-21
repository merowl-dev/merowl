const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const { unzipSync, strFromU8 } = require('node:module').createRequire(
  require.resolve('../../apps/api/package.json'),
)('fflate')
const { report, phaseQuote, readPlan } = require('../../packages/core/dist/index.js')
module.exports = async function investigations({ call, get, path, session, db, modelId, fileId }) {
  const base = path + '/analyses'
  const send = (url, value, headers) => call('POST', url, value, session, headers)
  const quote = await send(base + '/estimate', { question: 'total 无法正常执行', modelId, fileId, line: 1 })
  assert.equal(quote.statusCode, 200, quote.body)
  const row = quote.json(),
    url = base + '/' + row.analysisId
  const confirm = (round) =>
    send(url + '/confirm', { roundId: round.id, confirmed: true }, { 'idempotency-key': round.id })
  assert.equal((await get(url, session)).json().rounds.length, 1)
  assert.equal(
    (
      await send(
        path + '/questions/' + row.id + '/confirm',
        { confirmed: true },
        { 'idempotency-key': randomUUID() },
      )
    ).statusCode,
    404,
  )
  assert.equal((await confirm(row)).statusCode, 202)
  assert.equal((await confirm(row)).statusCode, 202)
  const stage1 = await db.intelligence.claim(
    row.id,
    () => ['fixture'],
    () => true,
  )
  assert.ok(stage1)
  const plan = readPlan('{"query":"total","tool":"symbol"}', 'total')
  const next = {
    ...phaseQuote('report', stage1.question, stage1.evidence, stage1, plan),
    id: randomUUID(),
    context: { ...row.context, plan, trace: ['symbol'] },
  }
  const bill = { cost: '0.0001', input: 64, output: 36 }
  await db.intelligence.finish(row.id, { ...bill, next, answer: plan.hypothesis }, 'sending')
  const second = (await get(url, session)).json().rounds[1]
  assert.equal(second.status, 'preview')
  assert.equal((await confirm(second)).statusCode, 202)
  const stage2 = await db.intelligence.claim(
    second.id,
    () => ['fixture'],
    () => true,
  )
  assert.ok(stage2)
  const result = report(
    JSON.stringify({
      support: ['E1'],
      summary: '库存样例',
      hypothesis: '待核验',
      steps: ['先核验'],
      tests: ['覆盖边界'],
    }),
    stage2.evidence,
  )
  await db.intelligence.finish(
    second.id,
    {
      ...bill,
      result,
      questions: ['超时后如何释放库存？', '超时后如何释放库存？'],
      answer: result.summary,
      citations: result.support,
    },
    'sending',
  )
  assert.equal((await get(url, session)).json().rounds[1].result.level, 2)
  const kb = path + '/knowledge'
  const library = async () => (await get(kb, session)).json()
  const preview = async (useKnowledge = true) =>
    (await send(base + '/estimate', { modelId, fileId, question: 'total 超时库存', useKnowledge })).json()
  const before = await library()
  assert.equal(before.questions.length, 1)
  assert.deepEqual((await preview()).context.knowledge, [])
  const save = {
    action: 'confirm',
    questionId: before.questions[0].id,
    body: '超时后必须释放库存',
    kind: 'business',
    source: { fileId, line: 1 },
  }
  assert.equal((await send(kb, { ...save, source: { fileId: randomUUID(), line: 1 } })).statusCode, 422)
  // 两个写入顺序都合法。两个版本都必须与后面的禁止规则构成冲突。
  const proposals = [save, { ...save, body: '超时后务必释放库存' }]
  const responses = await Promise.all(proposals.map((proposal) => send(kb, proposal)))
  assert.deepEqual(responses.map((r) => r.statusCode).sort(), [200, 409])
  const after = await library()
  assert.equal(after.entries.length, 1)
  assert.equal(after.questions[0].status, 'answered')
  const entry = after.entries[0]
  const winner = responses.findIndex((response) => response.statusCode === 200)
  assert.equal(entry.id, responses[winner].json().id)
  assert.equal(entry.body, proposals[winner].body)
  const stale = await preview()
  assert.equal(stale.context.knowledge[0].id, entry.id)
  assert.deepEqual((await preview(false)).context.knowledge, [])
  const lookup = async (query) => (await send(kb + '/search', { query })).json()
  assert.equal((await send(kb + '/search', { query: ' ' })).statusCode, 422)
  assert.ok((await lookup('total')).items.some((x) => x.channels.includes('符号')))
  assert.ok(
    (await lookup('inventory release')).items.some(
      (x) => x.id === entry.id && x.channels.includes('概念向量'),
    ),
  )
  const prior = await preview()
  const alternative = await send(kb, { action: 'confirm', kind: 'business', body: '超时后不得释放库存' })
  assert.equal(alternative.statusCode, 200, alternative.body)
  const dispute = (await library()).conflicts[0]
  assert.ok(dispute)
  assert.equal((await send(kb, { action: 'retire', id: entry.id, version: 1 })).statusCode, 409)
  assert.equal((await lookup('库存')).total, 0)
  assert.deepEqual((await preview()).context.knowledge, [])
  assert.equal(
    (
      await send(
        base + '/' + prior.analysisId + '/confirm',
        { roundId: prior.id, confirmed: true },
        { 'idempotency-key': prior.id },
      )
    ).statusCode,
    409,
  )
  const { reason, ...ids } = dispute
  const decision = {
    ...ids,
    action: 'resolve',
    outcome: ids.first === entry.id ? 'first' : 'second',
    note: '按已核对的订单文档执行',
  }
  assert.equal((await send(kb, { ...decision, note: '' })).statusCode, 422)
  assert.equal((await send(kb, { ...decision, second: randomUUID() })).statusCode, 409)
  const results = await Promise.all([send(kb, decision), send(kb, decision)])
  assert.deepEqual(results.map((x) => x.statusCode).sort(), [200, 409])
  const handled = await library()
  assert.equal(handled.decisions.length, 1)
  assert.equal(handled.decisions[0].pair.length, 2)
  assert.equal(handled.conflicts.length, 0)
  assert.equal((await lookup('库存')).items[0].id, entry.id)
  assert.equal(handled.entries.find((x) => x.id === alternative.json().id).active, false)
  const change = { action: 'edit', id: entry.id, version: 1, body: '超时后仅释放一次库存' }
  assert.equal((await send(kb, change)).statusCode, 200)
  assert.equal((await send(kb, change)).statusCode, 409)
  assert.equal(
    (
      await send(
        base + '/' + stale.analysisId + '/confirm',
        { roundId: stale.id, confirmed: true },
        { 'idempotency-key': stale.id },
      )
    ).statusCode,
    409,
  )
  assert.equal((await library()).entries[0].history[0].body, entry.body)
  assert.equal((await preview()).context.knowledge[0].version, 2)
  assert.equal((await send(kb, { action: 'retire', id: entry.id, version: 2 })).statusCode, 200)
  assert.deepEqual((await preview()).context.knowledge, [])
  assert.equal(
    (await get(kb.replace(/snapshots\/[^/]+/, 'snapshots/' + randomUUID()), session)).statusCode,
    404,
  )
  for (const kind of ['module', 'business', 'architecture', 'style']) {
    const input = { action: 'confirm', kind, body: '订单库存约束 ' + kind }
    assert.equal((await send(kb, input)).statusCode, 200)
    assert.equal((await send(kb, input)).statusCode, 409)
  }
  const queued = await preview()
  assert.equal(queued.context.knowledge.length, 3)
  assert.equal(
    (
      await send(
        base + '/' + queued.analysisId + '/confirm',
        { roundId: queued.id, confirmed: true },
        { 'idempotency-key': queued.id },
      )
    ).statusCode,
    202,
  )
  const used = queued.context.knowledge[0]
  assert.equal((await send(kb, { action: 'retire', id: used.id, version: used.version })).statusCode, 200)
  await assert.rejects(
    db.intelligence.claim(
      queued.id,
      () => ['fixture'],
      () => true,
    ),
    (e) => e.code === 'VERSION_MISMATCH',
  )
  await db.intelligence.finish(
    queued.id,
    { input: null, output: null, cost: '0', failure: 'CHECK_FAILED' },
    'reserved',
  )
  for (const times of [3, 5]) {
    const added = await send(kb, {
      action: 'confirm',
      kind: 'style',
      body: '网络错误最多重试' + times + '次',
    })
    assert.equal(added.statusCode, 200)
  }
  const coexist = await library()
  const { reason: why, ...combo } = coexist.conflicts[0]
  const resolve = { ...combo, action: 'resolve', outcome: 'both', note: '不同调用方分别适用' }
  assert.equal((await send(kb, resolve)).statusCode, 200)
  assert.equal((await lookup('重试')).total, 2)
  const update = coexist.entries.find((x) => x.id === combo.first)
  assert.equal(
    (await send(kb, { action: 'edit', id: update.id, version: 1, body: '网络错误最多重试7次' })).statusCode,
    200,
  )
  assert.equal((await lookup('重试')).total, 0)
  assert.equal((await send(kb, resolve)).statusCode, 409)
  const { reason: nextReason, ...newCombo } = (await library()).conflicts[0]
  assert.equal((await send(kb, { ...resolve, ...newCombo, outcome: 'neither' })).statusCode, 200)
  assert.equal((await lookup('重试')).total, 0)
  assert.equal((await library()).conflicts.length, 0)
  assert.equal((await library()).decisions.length, 3)
  const vote = { propose: true, rating: 'partial', note: '应添加边界用例', version: 1 }
  const pair = await Promise.all([send(url + '/feedback', vote), send(url + '/feedback', vote)])
  assert.deepEqual(pair.map((r) => r.statusCode).sort(), [201, 409])
  const proposed = (await library()).questions.filter((q) => q.question.includes(vote.note))
  assert.equal(proposed.length, 1)
  assert.equal(proposed[0].status, 'pending')
  assert.equal(
    (await library()).entries.some((e) => e.body === vote.note),
    false,
  )
  assert.equal((await send(url + '/export', { version: 1 })).statusCode, 409)
  const zip = await send(url + '/export', { version: 2 })
  assert.equal(zip.statusCode, 200)
  const entries = unzipSync(zip.rawPayload)
  assert.deepEqual(Object.keys(entries).sort(), [
    'CONTEXT.md',
    'IMPLEMENTATION.md',
    'REQUIREMENTS.md',
    'TASK.md',
    'TEST-PLAN.md',
    'references.json',
  ])
  assert.equal(JSON.parse(strFromU8(entries['references.json'])).version, 2)
  assert.ok(strFromU8(entries['TASK.md']).includes(vote.note))
  assert.ok(!strFromU8(entries['references.json']).includes('excerpt'))
  assert.equal((await send(url + '/feedback', { ...vote, rating: 'confirmed', version: 2 })).statusCode, 201)
  assert.equal((await get(url, session)).json().reviews.length, 2)
  assert.equal((await library()).questions.filter((q) => q.question.includes(vote.note)).length, 1)
  assert.equal(
    (await get(path + '/questions', session)).json().items.some((x) => x.id === row.id),
    false,
  )
}
