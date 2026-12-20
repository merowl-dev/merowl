const { randomUUID } = require('node:crypto')
const assert = require('node:assert/strict')
module.exports = async ({ get, call, path, base, session, fileId, db, modelId, confirm, keys }) => {
  const root = base.slice(0, -7) + '/bots',
    repoId = path.split('/repositories/')[1].split('/')[0]
  const list = async () => (await get(root, session)).json()
  const create = (d) => call('POST', root, d, session)
  const permissions = {
    ask: true,
    analysis: true,
    knowledge: false,
    remote: false,
    comment: false,
    label: false,
  }
  const data = {
    rules: {
      events: ['issues.opened'],
      includeLabels: ['bug'],
      excludeLabels: ['skip'],
      keywords: ['库存'],
      branches: [],
      ignoreDrafts: true,
    },
    name: '样例助手',
    role: 'maintainer',
    avatar: 'owl',
    tone: '简洁',
    duties: '检查订单流程',
    prompt: '请给出建议',
    permissions,
    repoIds: [repoId],
    modelId,
    enabled: true,
    budget: 0,
    mode: 'observe',
  }
  assert.equal((await create({ ...data, mode: 'auto' })).statusCode, 422)
  assert.equal((await create({ ...data, permissions: { ...permissions, merge: true } })).statusCode, 422)
  assert.equal((await create({ ...data, repoIds: [randomUUID()] })).statusCode, 404)
  assert.equal((await create({ ...data, modelId: randomUUID() })).statusCode, 409)
  const pair = await Promise.all([create(data), create({ ...data, name: '样例乙' })])
  assert.deepEqual(pair.map((r) => r.statusCode).sort(), [201, 409], pair.map((x) => x.body).join())
  const bot = pair.find((r) => r.statusCode === 201).json()
  await require('./bot-ops.cjs')({ call, get, root, session, bot, repoId, data,db })
  const info = await list()
  assert.equal(info.platformWrites, false)
  assert.equal(info.items.length, 1)
  assert.deepEqual(info.items[0].repoIds, [repoId])
  const patch = (version, overrides) =>
    call('PATCH', root + '/' + bot.id, { ...data, version, ...overrides }, session)
  const ask = (version, more = {}) =>
    call(
      'POST',
      path + '/questions/estimate',
      { bot: { id: bot.id, version }, modelId, fileId, question: 'total 应如何计算？', ...more },
      session,
    )
  assert.equal((await ask(1, { mode: 'knowledge' })).statusCode, 403)
  assert.equal((await ask(1, { mode: 'extract' })).statusCode, 403)
  assert.equal(
    (
      await call(
        'POST',
        path + '/analyses/estimate',
        { bot, modelId, fileId, question: 'total 计算问题', automatic: true },
        session,
      )
    ).statusCode,
    403,
  )
  const original = await ask(1)
  assert.equal(original.statusCode, 200, original.body)
  assert.equal(original.json().bot.prompt, data.prompt)
  assert.equal((await confirm(original.json())).statusCode, 429)
  const change = await patch(1, { mode: 'assist', budget: 1 })
  assert.equal(change.statusCode, 200, change.body)
  assert.equal((await patch(1, {})).statusCode, 409)
  assert.equal((await confirm(original.json())).statusCode, 409)
  const replay = await call(
    'POST',
    root + '/' + bot.id + '/simulate',
    {
      version: 2,
      revision: 1,
      delivery: randomUUID(),
      event: 'issues.opened',
      title: '库存异常',
      labels: ['bug'],
      repoId,
      branch: '',
      fromBot: false,
      draft: false,
    },
    session,
  )
  assert.equal(replay.statusCode, 200, replay.body)
  assert.equal(replay.json().matched, true)
  const q = (await ask(2)).json()
  assert.equal((await confirm(q)).statusCode, 202)
  assert.equal((await patch(2, { budget: 0 })).statusCode, 409)
  assert.equal((await patch(2, { enabled: false, budget: 1 })).statusCode, 200)
  await assert.rejects(
    db.intelligence.claim(q.id, keys, () => true),
    (e) => e.code === 'BOT_CHANGED',
  )
  await db.intelligence.finish(
    q.id,
    { input: null, output: null, cost: '0', failure: 'CHECK_FAILED' },
    'reserved',
  )
  assert.equal(Number((await list()).items[0].held), 0)
  assert.equal((await ask(3)).statusCode, 409)
  assert.equal((await patch(3, { budget: 1, mode: 'auto', prompt: '注意调用关系' })).statusCode, 200)
  const a = (
    await call(
      'POST',
      path + '/analyses/estimate',
      { bot: { id: bot.id, version: 4 }, modelId, fileId, question: 'total 计算问题', automatic: true },
      session,
    )
  ).json()
  const approve = (r) =>
    call(
      'POST',
      path + '/analyses/' + a.analysisId + '/confirm',
      { roundId: r.id, confirmed: true },
      session,
      { 'idempotency-key': r.id },
    )
  assert.equal((await approve(a)).statusCode, 202)
  const job = await db.intelligence.claim(a.id, keys, () => true)
  assert.equal(job.bot.prompt, '注意调用关系')
  await db.intelligence.finish(
    a.id,
    {
      answer: '初筛',
      cost: '0.0001',
      input: 10,
      output: 2,
      next: {
        id: randomUUID(),
        evidence: a.evidence,
        context: a.context,
        estimate: 1,
        ceiling: 2,
        reserved: '0.0001',
      },
    },
    'sending',
  )
  const report = (await get(path + '/analyses/' + a.analysisId, session)).json().rounds[1]
  assert.equal(report.bot.version, 4)
  assert.equal(Number((await list()).items[0].used), 0.0001)
  assert.equal((await patch(4, { budget: 1, repoIds: [] })).statusCode, 200)
  assert.equal((await approve(report)).statusCode, 409)
  assert.equal((await ask(5)).statusCode, 409)
  assert.equal((await patch(5, { mode: 'auto', budget: 1 })).statusCode, 422)
  assert.equal((await get(root + '/' + bot.id + '/history', session)).json().items.length, 5)
}
