const { randomUUID } = require('node:crypto')
const assert = require('node:assert/strict')
const { createStore } = require('../../packages/storage/dist/index.js')

// 只验证本地报价、权限和账务事务，不向模型发起网络请求。
module.exports = async function questions({ call, get, target, session, client, fileId, snapshot }) {
  const path = target + '/snapshots/' + snapshot
  const base = target.split('/repositories/')[0] + '/models'
  const data = { endpoint: 'http://127.0.0.1:11434/v1', model: 'fixture', input: 1, output: 1, budget: 10 }
  const saved = process.env.MEROWL_AI_ENDPOINTS
  process.env.MEROWL_AI_ENDPOINTS = data.endpoint
  const db = createStore()
  try {
    const forbidden = await call('POST', base, { ...data, endpoint: 'https://example.org/v1' }, session)
    assert.equal(forbidden.statusCode, 403)
    const added = await call('POST', base, data, session)
    assert.equal(added.statusCode, 201, added.body)
    const modelId = added.json().id
    assert.ok(!Object.hasOwn(added.json(), 'secret'))
    const preview = async () => {
      const res = await call(
        'POST',
        path + '/questions/estimate',
        { question: 'total 是如何实现的？', modelId, fileId, line: 1 },
        session,
      )
      assert.equal(res.statusCode, 200, res.body)
      return res.json()
    }
    const a = await preview(),
      b = await preview()
    assert.equal(a.evidence[0].fileId, fileId)
    assert.equal((await client.query('select count(*) from ai_attempts')).rows[0].count, '0')
    await client.query('update ai_models set budget=ceil($1::numeric*10000)/10000 where id=$2', [
      a.reserved,
      modelId,
    ])
    const confirm = (ticket) =>
      call('POST', path + '/questions/' + ticket.id + '/confirm', { confirmed: true }, session, {
        'idempotency-key': ticket.id,
      })
    const results = await Promise.all([confirm(a), confirm(b)])
    assert.deepEqual(results.map((x) => x.statusCode).sort(), [202, 429])
    const ticket = results[0].statusCode === 202 ? a : b
    assert.equal((await confirm(ticket)).statusCode, 202)
    assert.equal((await client.query('select count(*) from ai_attempts')).rows[0].count, '1')
    const keys = () => ['fixture']
    assert.ok(await db.intelligence.claim(ticket.id, keys, () => true))
    assert.equal(await db.intelligence.claim(ticket.id, keys, () => true), undefined)
    const answer = { answer: '测试结果 [E1]', citations: ['E1'], cost: '0.00008', input: 50, output: 30 }
    await db.intelligence.finish(ticket.id, answer, 'sending')
    await db.intelligence.finish(ticket.id, answer, 'sending')
    const row = (await client.query('select * from ai_models where id=$1', [modelId])).rows[0]
    assert.equal(Number(row.held), 0)
    assert.equal(Number(row.spent), 0.00008)
    assert.equal((await get(path + '/questions/' + ticket.id, session)).json().status, 'done')
    const change = (budget) =>
      call('PATCH', base + '/' + modelId, { budget, previousBudget: Number(row.budget) }, session)
    assert.equal((await change(0)).statusCode, 409)
    assert.equal((await change(1)).statusCode, 204)
    assert.equal((await change(2)).statusCode, 409)
    const metrics = (await get(base, session)).json().items[0]
    assert.equal(metrics.tokens, '80')
    assert.equal(metrics.calls, 1)
    await require('./investigations.cjs')({ call, get, path, session, db, modelId, fileId })
    const quoteMode = (mode, extra = {}) =>
      call(
        'POST',
        path + '/questions/estimate',
        { question: '订单库存约束', modelId, mode, ...extra },
        session,
      )
    assert.equal((await quoteMode('extract')).statusCode, 422)
    const learn = (await quoteMode('extract', { fileId, line: 1 })).json()
    assert.equal(learn.context.mode, 'extract')
    assert.equal(learn.analysisId, null)
    assert.equal(learn.evidence.length, 1)
    const knowledge = (await quoteMode('knowledge')).json()
    assert.ok(knowledge.context.knowledge.length)
    assert.equal(knowledge.phase, null)
    assert.equal((await confirm(knowledge)).statusCode, 202)
    const ready = await db.intelligence.claim(knowledge.id, keys, () => true)
    assert.equal(ready.context.knowledge[0].version, knowledge.context.knowledge[0].version)
    await db.intelligence.finish(
      knowledge.id,
      { ...answer, answer: '库存 [K1]', citations: ['K1'] },
      'sending',
    )
    assert.deepEqual((await get(path + '/questions/' + knowledge.id, session)).json().citations, ['K1'])
    await require('./intake.cjs')({ call, get, path, session, db, modelId, fileId, client, keys, confirm })
    await require('./bots.cjs')({ get, call, path, base, session, fileId, db, modelId, confirm, keys })
    await require('./policy.cjs')({ get, call, path, base, session, data, fileId, db, client, confirm, keys })
    const q = await preview()
    await call('PATCH', base + '/' + modelId, { enabled: false }, session)
    assert.equal((await confirm(q)).statusCode, 409)
    assert.equal((await call('DELETE', base + '/' + modelId, undefined, session)).statusCode, 204)
  } finally {
    if (saved === undefined) delete process.env.MEROWL_AI_ENDPOINTS
    else process.env.MEROWL_AI_ENDPOINTS = saved
    await db.close()
  }
}
