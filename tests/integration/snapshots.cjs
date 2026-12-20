const assert = require('node:assert/strict')
const { randomUUID, createHash } = require('node:crypto')
const { mkdtempSync, rmSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { execFileSync } = require('node:child_process')
const { scanLocal } = require('../../apps/worker/dist/local-git.js')
const { revision } = require('../../apps/worker/dist/build-index.js')
const fixture = require('./local-fixture.cjs')

module.exports = async function snapshots({ store, call, get, target, session, claim, client }) {
  const dir = mkdtempSync(join(tmpdir(), 'merowl-snapshots-'))
  try {
    const root = join(dir, 'merowl-demo')
    const first = fixture(dir)
    const publish = async (job) => {
      const result = await scanLocal(
        dir,
        'merowl-demo',
        job.ref,
        job.source
          ? {
              pin: (commit) => store.code.pin(job, commit),
              check: () => store.authorized(job),
              previous: () => store.code.previous(job, revision),
            }
          : undefined,
      )
      assert.equal(result.failure, undefined)
      assert.equal(await store.finish(job, result), true)
      return result
    }
    await publish(claim)
    const post = (path, payload, headers) => call('POST', target + path, payload, session, headers)
    const index = async (ref) => {
      const headers = { 'idempotency-key': randomUUID() }
      const data = { ref, includeSource: true }
      const res = await post('/indexes', data, headers)
      assert.equal(res.statusCode, 202, res.body)
      assert.deepEqual((await post('/indexes', data, headers)).json(), res.json())
      assert.equal((await post('/indexes', data, { 'idempotency-key': randomUUID() })).statusCode, 409)
      return store.claim(res.json().taskId)
    }
    const indexed = await publish(await index('HEAD'))
    assert.equal(indexed.commit, first)
    assert.equal(indexed.index.stats.computed, 2)
    const history = async () => (await get(target + '/snapshots', session)).json()
    const previous = (await history()).current
    const tree = async (snapshot) =>
      (await get(target + '/snapshots/' + snapshot + '/tree', session)).json().items
    const files = await tree(previous)
    const file = files.find((x) => x.path === 'src/main.ts')
    assert.equal(file.status, 'parsed')
    const filePath = '/snapshots/' + previous + '/files/' + file.fileId
    const range = { startLine: 1, endLine: 1 }
    const evidence = await post(filePath + '/evidence', range)
    assert.equal(evidence.statusCode, 200, evidence.body)
    assert.equal(evidence.json().digest, createHash('sha256').update('export {}').digest('hex'))
    assert.equal(evidence.json().commit, first)
    assert.equal((await post(filePath + '/evidence', { ...range, endLine: 10 })).statusCode, 422)
    assert.equal(
      (await get(target + '/snapshots/' + randomUUID() + '/files/' + file.fileId, session)).statusCode,
      404,
    )
    const second = 'export function total(){ return amount() }'
    execFileSync('git', ['fast-import', '--quiet'], {
      cwd: root,
      windowsHide: true,
      env: {
        PATH: process.env.PATH,
        SystemRoot: process.env.SystemRoot,
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_CONFIG_NOSYSTEM: '1',
      },
      input:
        'commit refs/heads/main\ncommitter Demo <test@example.org> 1700000001 +0000\ndata 6\nchange\nfrom ' +
        first +
        '\nR README.md GUIDE.md\nD src/main.ts\nM 100644 inline src/cart.ts\ndata ' +
        second.length +
        '\n' +
        second +
        '\n\n',
    })
    const next = await index('main')
    assert.equal((await history()).current, previous)
    const updated = await publish(next)
    assert.equal(updated.index.stats.reused, 1)
    assert.equal(updated.index.stats.computed, 1)
    assert.equal(updated.index.stats.deleted, 2)
    const now = (await history()).current
    assert.notEqual(now, previous)
    assert.deepEqual(
      (await tree(now)).map((f) => f.path),
      ['GUIDE.md', 'src/cart.ts'],
    )
    assert.deepEqual((await post(filePath + '/evidence', range)).json(), evidence.json())
    for (const [kind, query] of [
      ['path', 'cart.ts'],
      ['text', 'return'],
      ['symbol', 'total'],
      ['call', 'amount'],
    ]) {
      const response = await post('/snapshots/' + now + '/search', { kind, query })
      assert.equal(response.statusCode, 200, response.body)
      assert.equal(response.json().items[0].path, 'src/cart.ts')
    }
    const map = (await get(target + '/snapshots/' + now + '/graph', session)).json().graph
    assert.ok(map.edges.some((e) => e.label === 'amount'))
    await require('./questions.cjs')({
      call,
      get,
      target,
      client,
      session,
      snapshot: now,
      fileId: (await tree(now)).find((f) => f.path === 'src/cart.ts').fileId,
    })
    assert.ok(map.catalog.find((x) => x.path === 'GUIDE.md').document)
    assert.ok(map.catalog.find((x) => x.path === 'src/cart.ts').names.includes('total'))
    const kb = (id) => '/snapshots/' + id + '/knowledge'
    const library = async (id) => (await get(target + kb(id), session)).json().entries
    const save = async (id, path, body) => {
      const fileId = (await tree(id)).find((x) => x.path === path).fileId
      const result = await post(kb(id), {
        action: 'confirm',
        kind: 'module',
        body,
        source: { fileId, line: 1 },
      })
      assert.equal(result.statusCode, 200, result.body)
    }
    await save(now, 'GUIDE.md', '指南说明库存')
    await save(now, 'src/cart.ts', '购物车负责结算')
    const repeat = await publish(await index('HEAD'))
    assert.equal(repeat.index.stats.computed, 0)
    assert.equal((await client.query('SELECT count(*) FROM code_artifacts')).rows[0].count, '3')
    const same = (await history()).current
    const kept = (await library(same)).find((e) => e.body === '指南说明库存')
    assert.ok(kept.active && kept.origin.snapshot === now)
    const changed = 'export function total(){return 0}'
    execFileSync('git', ['fast-import', '--quiet'], {
      cwd: root,
      windowsHide: true,
      env: {
        PATH: process.env.PATH,
        SystemRoot: process.env.SystemRoot,
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_CONFIG_NOSYSTEM: '1',
      },
      input:
        'commit refs/heads/main\ncommitter Demo <test@example.org> 1700000002 +0000\ndata 4\nnext\nfrom ' +
        updated.commit +
        '\nM 100644 inline src/cart.ts\ndata ' +
        changed.length +
        '\n' +
        changed +
        '\n\n',
    })
    await publish(await index('HEAD'))
    const active = (await history()).current
    const list = await library(active)
    const guide = list.find((e) => e.body === kept.body)
    assert.ok(guide.active && guide.fileId !== kept.fileId)
    const outdated = list.find((e) => e.body === '购物车负责结算')
    assert.ok(!outdated.active && outdated.reason === 'changed')
    assert.ok(list.some((e) => e.reason === 'unbound' && !e.active))
    const accept = {
      action: 'review',
      id: outdated.id,
      version: outdated.version,
      body: '结算返回零值',
      source: { fileId: outdated.fileId, line: 1 },
    }
    assert.equal((await post(kb(active), accept)).statusCode, 200)
    assert.equal((await post(kb(active), accept)).statusCode, 409)
    assert.ok((await library(active)).find((e) => e.id === outdated.id).active)
    assert.ok((await library(same)).some((e) => e.body === '购物车负责结算' && e.active))
    await publish(await index(first))
    const rollback = await library((await history()).current)
    assert.ok(rollback.some((e) => e.reason === 'lineage' && !e.active))
    await publish(await index('HEAD'))
    const returned = (await history()).current
    assert.ok((await library(returned)).every((e) => !e.active))
    const failed = await index('missing')
    await store.finish(failed, { failure: 'INVALID_REF' })
    assert.equal((await history()).current, returned)
    const late = await index('HEAD')
    assert.equal((await call('DELETE', target, undefined, session, { 'if-match': '"1"' })).statusCode, 204)
    assert.equal(await store.finish(late, { commit: first, files: [] }), false)
    assert.equal((await get(target + filePath, session)).statusCode, 404)
    assert.equal((await client.query('SELECT count(*) FROM code_artifacts')).rows[0].count, '0')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
