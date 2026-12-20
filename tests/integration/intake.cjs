const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
module.exports = async ({ call, get, path, session, db, modelId, fileId, client, keys, confirm }) => {
  const post = (route, data) => call('POST', path + route, data, session)
  const doc = { name: 'rules.md', content: '订单处理\n超时释放库存' }
  assert.equal((await post('/materials', { ...doc, name: '../test.md' })).statusCode, 422)
  const saved = await post('/materials', doc)
  assert.equal(saved.statusCode, 200, saved.body)
  const id = saved.json().id
  assert.equal((await post('/materials', doc)).statusCode, 409)
  assert.equal((await get(path + '/materials/' + id, session)).json().content, doc.content)
  assert.equal((await get(path + '/materials/' + randomUUID(), session)).statusCode, 404)
  const items = [
    { id, material: true, line: 2 },
    { id: fileId, material: false, line: 1 },
  ]
  const estimate = async () => {
    const r = await post('/batches/estimate', { modelId, items })
    assert.equal(r.statusCode, 200, r.body)
    return r.json()
  }
  assert.equal((await post('/batches/estimate', { modelId, items: [items[0], items[0]] })).statusCode, 422)
  const preview = await estimate(),
    [a, b] = preview.rows
  assert.equal(a.evidence[0].excerpt, '超时释放库存')
  assert.equal((await confirm(a)).statusCode, 404)
  const action = (batch, action, version) =>
    post('/batches/' + batch.id + '/control', { confirmed: true, action, version })
  await client.query('update ai_models set budget=0 where id=$1', [modelId])
  assert.equal((await action(preview, 'start', 1)).statusCode, 429)
  await client.query('update ai_models set budget=1 where id=$1', [modelId])
  const hold = async () =>
    Number((await client.query('select held from ai_models where id=$1', [modelId])).rows[0].held)
  const starts = await Promise.all([action(preview, 'start', 1), action(preview, 'start', 1)])
  assert.deepEqual(starts.map((r) => r.statusCode).sort(), [200, 409], starts.map((r) => r.body).join())
  assert.equal(await hold(), Number(preview.total))
  const claim = (q) => db.intelligence.claim(q.id, keys, () => true)
  assert.equal(await claim(b), undefined)
  assert.equal((await action(preview, 'pause', 2)).statusCode, 200)
  assert.equal(await claim(a), undefined)
  assert.equal((await action(preview, 'resume', 3)).statusCode, 200)
  assert.equal((await claim(a)).context.materialId, id)
  assert.equal(await claim(a), undefined)
  const draft = { body: '订单必须释放库存', kind: 'business', source: 'E1' }
  const result = { cost: '0', input: 42, output: 7, answer: '候选', result: { drafts: [draft] } }
  await db.intelligence.finish(a.id, result, 'sending')
  assert.equal(await hold(), Number(b.reserved))
  assert.equal((await action(preview, 'cancel', 4)).statusCode, 200)
  assert.equal(await hold(), 0)
  assert.equal(await claim(b), undefined)
  const review = (items) => post('/batches/' + preview.id + '/review', { accept: true, items })
  const row = { id: a.id, index: 0, body: draft.body, kind: draft.kind }
  assert.equal((await review([row, { ...row, id: b.id }])).statusCode, 409)
  const reviews = await Promise.all([review([row]), review([row])])
  assert.deepEqual(reviews.map((r) => r.statusCode).sort(), [200, 409])
  const entries = (await get(path + '/knowledge', session)).json().entries.filter((x) => x.materialId === id)
  assert.equal(entries.length, 1)
  assert.equal(entries[0].line, 2)
  const manual = await post('/knowledge', {
    action: 'confirm',
    material: { id, line: 1 },
    kind: 'module',
    body: '订单处理流程',
  })
  assert.equal(manual.statusCode, 200, manual.body)
  const hits = (await post('/knowledge/search', { query: '订单处理流程' })).json().items
  assert.equal(hits[0].materialId, id)
  const fail = await estimate()
  assert.equal((await action(fail, 'start', 1)).statusCode, 200)
  assert.ok(await claim(fail.rows[0]))
  await db.intelligence.finish(
    fail.rows[0].id,
    { cost: '0', input: 10, output: 0, failure: 'OUTPUT_INCOMPLETE' },
    'sending',
  )
  assert.equal(await claim(fail.rows[1]), undefined)
  assert.equal((await action(fail, 'cancel', 2)).statusCode, 200)
  assert.equal(await hold(), 0)
  const stale = await estimate()
  await client.query("UPDATE knowledge_batches SET expires=now()-interval '1 second' WHERE id=$1", [stale.id])
  assert.equal((await action(stale, 'start', 1)).statusCode, 409)
  assert.equal(await hold(), 0)
}
