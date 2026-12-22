const assert = require('node:assert/strict')
const { randomUUID, createHash } = require('node:crypto')
const { runGithub } = require('../../apps/worker/dist/github-jobs.js')
const { scanGithub } = require('../../apps/worker/dist/github.js')
module.exports = async ({ client, call, get, base, session, projectId, workspaceId, store }) => {
  const saved = process.env.MEROWL_GITHUB_REPOSITORIES
  process.env.MEROWL_GITHUB_REPOSITORIES = JSON.stringify([
    { workspaceId, remoteId: '333', fullName: 'example/demo' },
  ])
  try {
    const dashboard = async () => (await get(base + '/github', session)).json()
    const remote = (await dashboard()).targets[0]
    const headers = () => ({ 'idempotency-key': randomUUID() })
    const connect = (remoteId) =>
      call('POST', base + '/github/connect', { remoteId, projectId, ref: 'main' }, session, headers())
    assert.equal((await connect('444')).statusCode, 403)
    assert.equal(
      (
        await call(
          'POST',
          base + '/repositories',
          { mountKey: remote.mountKey, projectId, ref: 'HEAD' },
          session,
          headers(),
        )
      ).statusCode,
      403,
    )
    const linked = await connect('333')
    assert.equal(linked.statusCode, 202, linked.body)
    const { repoId, taskId } = linked.json()
    const claim = await store.repositories.claim(taskId)
    assert.equal(claim.github.remoteId, '333')
    const text = Buffer.from(
      'export function read(){\n' + '  // context\n'.repeat(12) + '  return 1\n}\nconst unrelated=42\n',
    )
    const blob = createHash('sha1')
      .update('blob ' + text.length + '\0')
      .update(text)
      .digest('hex')
    const sha = 'a'.repeat(40),
      tree = 'b'.repeat(40)
    const meta = { id: 333, full_name: 'example/demo', private: false }
    let fail = false,
      reads = 0
    const transport = async (url, init) => {
      assert.equal(init.redirect, 'error')
      assert.ok(!init.headers.Authorization)
      const u = new URL(url)
      if (u.pathname.endsWith('/demo')) return Response.json(meta)
      if (u.pathname.includes('/commits/'))
        return Response.json({ sha, parents: [], commit: { tree: { sha: tree } } })
      if (u.pathname.includes('/git/trees/'))
        return Response.json({
          sha: tree,
          truncated: fail,
          tree: ['README.md', 'src/demo.ts', '.env', 'vendor/data', 'link'].map((path) => ({
            sha: blob,
            path,
            size: text.length,
            mode: path === 'link' ? '120000' : '100644',
            type: 'blob',
          })),
        })
      if (u.pathname.endsWith(blob)) {
        reads++
        return Response.json({ sha: blob, encoding: 'base64', content: text.toString('base64') })
      }
      const issue = {
        number: 2,
        title: '合成问题',
        state: 'closed',
        labels: [{ name: 'bug' }],
        body: '<b>text</b>',
        user: { login: 'tester' },
        updated_at: '2026-01-01T00:00:00Z',
      }
      if (u.searchParams.get('page') === '1')
        return Response.json([{ ...issue, number: 3, pull_request: {} }], {
          headers: { link: '<https://example.invalid>; rel="next"' },
        })
      if (fail) return new Response(null, { status: 403, headers: { 'x-ratelimit-remaining': '0' } })
      return Response.json([issue])
    }
    const listing = await scanGithub(remote, 'main', undefined, transport)
    assert.equal(reads, 0)
    assert.deepEqual(
      listing.files.map((f) => f.path),
      ['README.md', 'src/demo.ts'],
    )
    assert.ok(await store.repositories.finish(claim, listing))
    const ctx = {
      pin: async (id) => assert.equal(id, sha),
      previous: async () => ({ paths: [], cache: [] }),
      check: async () => true,
    }
    const indexed = await scanGithub(remote, 'main', ctx, transport)
    assert.equal(indexed.index.artifacts.length, 2)
    assert.ok(indexed.index.artifacts.every((a) => a.content === text.toString()))
    const endpoint = base + '/repositories/' + repoId + '/github/issues'
    const sync = (key, access = 'public') => call('POST', endpoint + '/sync', { access }, session, key)
    assert.equal((await sync(headers(), 'installation')).statusCode, 403)
    const key = headers()
    const added = await sync(key)
    assert.equal(added.statusCode, 202, added.body)
    assert.deepEqual((await sync(key)).json(), added.json())
    assert.equal((await sync(headers())).statusCode, 409)
    await runGithub(store.github, transport)
    const list = (await get(endpoint, session)).json()
    assert.deepEqual(
      list.items.map((i) => i.number),
      [2],
    )
    assert.equal((await get(endpoint + '/2', session)).json().body, issueBody())
    fail = true
    await assert.rejects(scanGithub(remote, 'main', undefined, transport), /TREE_LIMIT/)
    await sync(headers())
    await runGithub(store.github, transport)
    assert.equal((await dashboard()).jobs[0].failure, 'RATE_LIMIT')
    assert.equal((await get(endpoint, session)).json().items.length, 1)
    await require('./issue-center.cjs')({
      client,
      call,
      get,
      base,
      repoId,
      session,
      store,
      remote,
      indexed,
      headers,
    })
    await require('./pr-review.cjs')({
      client,
      call,
      get,
      base,
      repoId,
      workspaceId,
      session,
      store,
      remote,
      headers,
    })
    assert.equal(
      (await call('DELETE', base + '/repositories/' + repoId, undefined, session, { 'if-match': '"1"' }))
        .statusCode,
      204,
    )
    assert.equal((await get(endpoint, session)).statusCode, 404)
    assert.deepEqual(
      (
        await client.query(
          'SELECT (SELECT count(*)::int FROM pull_reviews WHERE repo_id=$1) AS reviews, (SELECT count(*)::int FROM github_pulls WHERE repo_id=$1) AS pulls, (SELECT count(*)::int FROM github_pull_files WHERE repo_id=$1) AS files, (SELECT count(*)::int FROM github_pull_links WHERE repo_id=$1) AS links',
          [repoId],
        )
      ).rows[0],
      { reviews: 0, pulls: 0, files: 0, links: 0 },
    )
  } finally {
    if (saved === undefined) delete process.env.MEROWL_GITHUB_REPOSITORIES
    else process.env.MEROWL_GITHUB_REPOSITORIES = saved
  }
}
function issueBody() {
  return '<b>text</b>'
}
