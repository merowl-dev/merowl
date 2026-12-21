import test from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes, randomUUID, createHmac } from 'node:crypto'
import { webhookGate } from './webhook-gate.mjs'
test('专用中继拒绝旁路与篡改，转发只含固定请求头及原始正文', async (t) => {
  const key = randomBytes(32).toString('hex'),
    payload = '{"hello": "world"}'
  let calls = 0
  const gate = webhookGate(key, async (url, init) => {
    calls++
    assert.equal(url, 'http://127.0.0.1:3000/api/v1/github/webhook')
    if (calls === 1) assert.equal(init.body.toString(), payload)
    else {
      assert.equal(init.headers['x-github-event'], 'issues')
      assert.equal(JSON.parse(init.body.toString()).issue.number, 42)
    }
    assert.equal(init.headers.cookie, undefined)
    assert.equal(init.headers.authorization, undefined)
    return new Response(null, { status: 204 })
  })
  await new Promise((r) => gate.listen(0, '127.0.0.1', r))
  t.after(() => gate.close())
  const url = 'http://127.0.0.1:' + gate.address().port
  const route = '/api/v1/github/webhook'
  const headers = {
    'content-type': 'application/json',
    'x-github-event': 'ping',
    'x-github-delivery': randomUUID(),
    'x-hub-signature-256': 'sha256=' + createHmac('sha256', key).update(payload).digest('hex'),
    cookie: 'test',
    authorization: 'test',
  }
  for (const path of ['/', '/api/health/live', route + '?test'])
    assert.equal((await fetch(url + path, { method: 'POST', headers, body: payload })).status, 404)
  assert.equal((await fetch(url + route)).status, 404)
  assert.equal((await fetch(url + route, { method: 'POST', headers, body: payload + ' ' })).status, 403)
  assert.equal((await fetch(url + route, { method: 'POST', headers, body: payload })).status, 204)
  const issue = JSON.stringify({ action: 'opened', issue: { number: 42 } })
  const signed = {
    ...headers,
    'x-github-event': 'issues',
    'x-github-delivery': randomUUID(),
    'x-hub-signature-256': 'sha256=' + createHmac('sha256', key).update(issue).digest('hex'),
  }
  assert.equal((await fetch(url + route, { method: 'POST', headers: signed, body: issue })).status, 204)
  assert.equal(calls, 2)
})
