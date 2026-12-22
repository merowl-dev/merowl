const assert = require('node:assert/strict')
const { randomUUID, randomBytes } = require('node:crypto')
const { mkdtempSync, writeFileSync, unlinkSync, rmdirSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { runGithub } = require('../../apps/worker/dist/github-jobs.js')
const { prReport } = require('../../packages/core/dist/pr-review.js')

module.exports = async ({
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
}) => {
  const originalEndpoints = process.env.MEROWL_AI_ENDPOINTS
  const originalKey = process.env.MEROWL_AI_KEY_FILE
  const keyDir = mkdtempSync(join(tmpdir(), 'merowl-pr-key-')),
    keyFile = join(keyDir, 'ai-key')
  writeFileSync(keyFile, randomBytes(32).toString('hex'), { mode: 0o600 })
  const endpoint = 'http://127.0.0.1:11434/v1'
  process.env.MEROWL_AI_KEY_FILE = keyFile
  process.env.MEROWL_AI_ENDPOINTS = endpoint
  try {
    const root = base + '/repositories/' + repoId
    const post = (path, body, h) => call('POST', root + path, body, session, h)
    const read = async (path) => (await get(root + path, session)).json()
    await client.query(
      "UPDATE github_work SET status='cancelled' WHERE workspace_id=$1 AND repo_id=$2 AND kind='issues' AND status IN ('queued','running')",
      [workspaceId, repoId],
    )
    await client.query(
      "UPDATE github_issues SET state='open' WHERE workspace_id=$1 AND repo_id=$2 AND number=2",
      [workspaceId, repoId],
    )
    const issueRow = (
      await client.query(
        'SELECT body,state FROM github_issues WHERE workspace_id=$1 AND repo_id=$2 AND number=2',
        [workspaceId, repoId],
      )
    ).rows[0]
    assert.ok(issueRow)
    assert.equal(issueRow.state, 'open')
    const originalIssueBody = issueRow.body
    const snapshot = await read('/snapshots')
    assert.ok(snapshot.current)

    const baseSha = '1'.repeat(40)
    let head7 = '2'.repeat(40),
      head8 = '3'.repeat(40),
      merged7 = false,
      updated7 = '2026-02-05T00:00:00Z',
      return7 = '2'
    const pull7 = () => ({
      number: 7,
      state: merged7 ? 'closed' : 'open',
      title: 'Fix #2 login',
      body: '登录读取修复',
      user: { login: 'dev' },
      draft: false,
      merged_at: merged7 ? '2026-02-07T00:00:00Z' : null,
      updated_at: updated7,
      base: { ref: 'main', sha: baseSha },
      head: { ref: 'fix-login', sha: head7 },
    })
    const currentPulls = () => [
      pull7(),
      {
        number: 8,
        state: 'open',
        title: 'Refactor demo',
        body: 'No issue link',
        user: { login: 'dev' },
        draft: false,
        merged_at: null,
        updated_at: '2026-02-04T00:00:00Z',
        base: { ref: 'main', sha: baseSha },
        head: { ref: 'refactor', sha: head8 },
      },
      {
        number: 9,
        state: 'closed',
        title: 'Old change',
        body: 'See #2',
        user: { login: 'dev' },
        draft: false,
        merged_at: '2026-02-03T00:00:00Z',
        updated_at: '2026-02-03T00:00:00Z',
        base: { ref: 'main', sha: baseSha },
        head: { ref: 'old', sha: '9'.repeat(40) },
      },
      {
        number: 10,
        state: 'open',
        title: 'Unavailable compare',
        body: '',
        user: { login: 'dev' },
        draft: false,
        merged_at: null,
        updated_at: '2026-02-02T00:00:00Z',
        base: { ref: 'main', sha: baseSha },
        head: { ref: 'broken', sha: 'a'.repeat(40) },
      },
    ]
    const compare7 = () => ({
      merge_base_commit: { sha: '4'.repeat(40) },
      files: [
        {
          filename: 'src/demo.ts',
          status: 'modified',
          additions: 1,
          deletions: 1,
          changes: 2,
          patch:
            '@@ -1,3 +1,3 @@\n export function read(){\n-  return 1\n+  return ' +
            return7 +
            '\n }',
        },
        {
          filename: 'tests/demo.test.ts',
          status: 'added',
          additions: 1,
          deletions: 0,
          changes: 1,
          patch: "@@ -0,0 +1 @@\n+test('read')",
        },
      ],
    })
    const calls = []
    const pullTransport = async (url, init) => {
      const u = new URL(String(url))
      const method = init?.method ?? 'GET'
      calls.push({ url: String(url), method })
      assert.equal(method, 'GET')
      assert.equal(init?.redirect, 'error')
      assert.ok(!init?.headers?.Authorization)
      if (u.pathname === '/repos/example/demo')
        return Response.json({ id: 333, full_name: 'example/demo', private: false })
      if (u.pathname === '/repos/example/demo/pulls') return Response.json(currentPulls())
      if (!merged7 && u.pathname === `/repos/example/demo/compare/${baseSha}...${head7}`)
        return Response.json(compare7())
      if (u.pathname === `/repos/example/demo/compare/${baseSha}...${head8}`)
        return Response.json({
          merge_base_commit: { sha: '5'.repeat(40) },
          files: [
            {
              filename: 'README.md',
              status: 'modified',
              additions: 1,
              deletions: 0,
              changes: 1,
              patch: '@@ -1 +1,2 @@\n line\n+new',
            },
          ],
        })
      if (u.pathname === `/repos/example/demo/compare/${baseSha}...${'a'.repeat(40)}`)
        return new Response(null, { status: 404 })
      throw Error('unexpected GitHub request ' + u.pathname)
    }

    const syncPulls = (key, access = 'public') => post('/github/pulls/sync', { access }, key)
    assert.equal((await syncPulls(headers(), 'installation')).statusCode, 403)
    const firstKey = headers()
    const accepted = await syncPulls(firstKey)
    assert.equal(accepted.statusCode, 202, accepted.body)
    assert.deepEqual((await syncPulls(firstKey)).json(), accepted.json())
    const busySync = await syncPulls(headers())
    assert.equal(busySync.statusCode, 409)
    assert.equal(busySync.json().code, 'SYNC_IN_PROGRESS')
    assert.equal(await runGithub(store.github, pullTransport), true)
    const listed = await read('/github/pulls')
    assert.deepEqual(
      listed.items.map((p) => p.number),
      [7, 8, 9, 10],
    )
    assert.equal(listed.snapshot.id, snapshot.current)
    const listed7 = listed.items.find((p) => p.number === 7)
    assert.deepEqual(listed7.links, [{ issueNumber: 2, relation: 'fixes', source: 'title' }])
    assert.equal(listed7.mergeBaseSha, '4'.repeat(40))
    assert.equal(listed7.totalFiles, 2)
    assert.equal(listed7.filesTruncated, false)
    assert.equal(listed7.compareError, null)
    assert.equal(listed7.latest, null)
    assert.equal(listed7.stale, false)
    assert.equal(listed.items.find((p) => p.number === 8).mergeBaseSha, '5'.repeat(40))
    assert.deepEqual(listed.items.find((p) => p.number === 8).links, [])
    assert.equal(listed.items.find((p) => p.number === 9).state, 'closed')
    assert.equal(listed.items.find((p) => p.number === 9).merged, true)
    assert.equal(listed.items.find((p) => p.number === 10).compareError, 'COMPARE_DENIED')
    assert.equal(listed.items.find((p) => p.number === 10).mergeBaseSha, null)
    const detail7 = await read('/github/pulls/7')
    assert.equal(detail7.files.length, 2)
    assert.ok(detail7.files.some((f) => f.path === 'src/demo.ts' && f.patch.includes('return 2')))
    assert.deepEqual(detail7.reviews, [])
    assert.ok(calls.length > 0)
    assert.ok(calls.every((c) => c.method === 'GET'))

    const createModel = async (body) => {
      const res = await call(
        'POST',
        base + '/models',
        { endpoint, input: 1, output: 1, budget: 10, ...body },
        session,
      )
      assert.equal(res.statusCode, 201, res.body)
      return res.json().id
    }
    const modelId = await createModel({ model: 'pr-fixture', key: 'fixture-pr-key' })
    const zeroId = await createModel({ model: 'pr-zero', budget: 0 })
    const models = await (await get(base + '/models', session)).json()
    const credentialId = models.items.find((m) => m.id === modelId)?.credentialId
    assert.ok(credentialId)
    const bind = (task, id) =>
      client.query(
        "INSERT INTO ai_routes(workspace_id,repo_id,task,model_id) VALUES($1,$2,$3,$4) ON CONFLICT(workspace_id,repo_id,task) DO UPDATE SET version=ai_routes.version+1,model_id=$4",
        [workspaceId, repoId, task, id],
      )
    const estimate = (n, body) => post(`/github/pulls/${n}/reviews/estimate`, body)
    const confirm = (n, id, body, h) => post(`/github/pulls/${n}/reviews/${id}/confirm`, body, h)

    await bind('pr', zeroId)
    const bound = await estimate(7, { modelId })
    assert.equal(bound.statusCode, 409)
    assert.equal(bound.json().code, 'BINDING_CHANGED')
    await bind('pr', modelId)
    const firstEstimate = await estimate(7, { modelId, issueNumber: 2, focus: '检查登录' })
    assert.equal(firstEstimate.statusCode, 200, firstEstimate.body)
    const p7old = firstEstimate.json()
    assert.equal(p7old.review.status, 'preview')
    assert.equal(p7old.review.version, null)
    assert.equal(p7old.review.modelId, modelId)
    assert.equal(p7old.review.issueNumber, 2)
    assert.equal(p7old.review.stale, false)
    assert.equal(p7old.context.issue.number, 2)
    assert.equal(p7old.context.pull.number, 7)
    assert.equal(p7old.context.focus, '检查登录')
    assert.ok(Number(p7old.review.reserved) > 0)
    assert.ok(p7old.evidence.some((e) => e.kind === 'diff' && e.path === 'src/demo.ts'))
    assert.ok(p7old.evidence.some((e) => e.kind === 'base' && e.path === 'src/demo.ts'))

    const notLinked = await estimate(8, { modelId, issueNumber: 2 })
    assert.equal(notLinked.statusCode, 422)
    assert.equal(notLinked.json().code, 'ISSUE_NOT_LINKED')
    const mergedEstimate = await estimate(9, { modelId })
    assert.equal(mergedEstimate.statusCode, 409)
    assert.equal(mergedEstimate.json().code, 'PR_MERGED')
    const noCompare = await estimate(10, { modelId })
    assert.equal(noCompare.statusCode, 409)
    assert.equal(noCompare.json().code, 'COMPARE_UNAVAILABLE')

    await bind('pr', zeroId)
    const bindingChanged = await confirm(7, p7old.review.id, { confirmed: true }, headers())
    assert.equal(bindingChanged.statusCode, 409)
    assert.equal(bindingChanged.json().code, 'BINDING_CHANGED')
    await bind('pr', modelId)
    const disabled = await call(
      'PATCH',
      base + '/ai/credentials/' + credentialId,
      { version: 1, enabled: false },
      session,
    )
    assert.equal(disabled.statusCode, 204, disabled.body)
    const disabledEstimate = await estimate(7, { modelId })
    assert.equal(disabledEstimate.statusCode, 409)
    assert.equal(disabledEstimate.json().code, 'MODEL_DISABLED')
    const enabled = await call(
      'PATCH',
      base + '/ai/credentials/' + credentialId,
      { version: 2, enabled: true },
      session,
    )
    assert.equal(enabled.statusCode, 204, enabled.body)
    const credentialChanged = await confirm(7, p7old.review.id, { confirmed: true }, headers())
    assert.equal(credentialChanged.statusCode, 409)
    assert.equal(credentialChanged.json().code, 'CREDENTIAL_CHANGED')

    const freshEstimate = await estimate(7, { modelId, issueNumber: 2, focus: '检查登录' })
    assert.equal(freshEstimate.statusCode, 200, freshEstimate.body)
    const p7 = freshEstimate.json()

    await bind('pr', zeroId)
    const zeroEstimate = await estimate(8, { modelId: zeroId })
    assert.equal(zeroEstimate.statusCode, 200, zeroEstimate.body)
    const p8zero = zeroEstimate.json()
    assert.equal(p8zero.context.issue, null)
    assert.deepEqual(p8zero.context.links, [])
    const zeroConfirm = await confirm(8, p8zero.review.id, { confirmed: true }, headers())
    assert.equal(zeroConfirm.statusCode, 429)
    assert.equal(zeroConfirm.json().code, 'BUDGET_EXHAUSTED')
    await bind('pr', modelId)

    await client.query(
      "INSERT INTO ai_limits(workspace_id,scope,target,amount) VALUES($1,'task','pr',0.0001) ON CONFLICT(workspace_id,scope,target) DO UPDATE SET amount=EXCLUDED.amount",
      [workspaceId],
    )
    const limitConfirm = await confirm(7, p7.review.id, { confirmed: true }, headers())
    assert.equal(limitConfirm.statusCode, 429)
    assert.equal(limitConfirm.json().code, 'BUDGET_EXHAUSTED')
    assert.equal(
      Number(
        (await client.query('SELECT held::text AS held FROM ai_models WHERE id=$1', [modelId])).rows[0]
          .held,
      ),
      0,
    )
    assert.equal(
      (await client.query('SELECT count(*)::int AS n FROM ai_attempts WHERE id=$1', [p7.review.id]))
        .rows[0].n,
      0,
    )
    await client.query("DELETE FROM ai_limits WHERE workspace_id=$1 AND scope='task' AND target='pr'", [
      workspaceId,
    ])
    const key7 = randomUUID()
    const badConfirm = await confirm(7, p7.review.id, { confirmed: false }, { 'idempotency-key': key7 })
    assert.equal(badConfirm.statusCode, 422)
    const [first, second] = await Promise.all([
      confirm(7, p7.review.id, { confirmed: true }, { 'idempotency-key': key7 }),
      confirm(7, p7.review.id, { confirmed: true }, { 'idempotency-key': key7 }),
    ])
    assert.equal(first.statusCode, 202, first.body)
    assert.equal(second.statusCode, 202, second.body)
    assert.deepEqual(first.json(), second.json())
    const queued7 = first.json()
    assert.equal(queued7.status, 'queued')
    assert.equal(queued7.version, 1)
    const held7 = (
      await client.query('SELECT held::text AS held,spent::text AS spent FROM ai_models WHERE id=$1', [
        modelId,
      ])
    ).rows[0]
    assert.equal(Number(held7.held), Number(queued7.reserved))
    const attempt7 = (
      await client.query(
        'SELECT status,task,repo_id AS "repoId",project_id AS "projectId",actor_id AS "actorId",credential_id AS "credentialId",credential_version AS "credentialVersion" FROM ai_attempts WHERE id=$1',
        [p7.review.id],
      )
    ).rows[0]
    assert.equal(attempt7.status, 'reserved')
    assert.equal(attempt7.task, 'pr')
    assert.equal(attempt7.repoId, repoId)
    assert.ok(attempt7.projectId)
    assert.ok(attempt7.actorId)
    assert.equal(attempt7.credentialId, credentialId)
    assert.equal(attempt7.credentialVersion, 3)
    const differentKey = await confirm(7, p7.review.id, { confirmed: true }, headers())
    assert.equal(differentKey.statusCode, 409)
    assert.equal(differentKey.json().code, 'ESTIMATE_STALE')
    const queuedPreviewRes = await estimate(7, { modelId })
    assert.equal(queuedPreviewRes.statusCode, 200)
    const busyConfirm = await confirm(
      7,
      queuedPreviewRes.json().review.id,
      { confirmed: true },
      headers(),
    )
    assert.equal(busyConfirm.statusCode, 409)
    assert.equal(busyConfirm.json().code, 'REVIEW_IN_PROGRESS')

    await assert.rejects(
      store.pulls.claim(
        p7.review.id,
        () => [remote.mountKey],
        () => false,
      ),
      (e) => e && e.code === 'POLICY_DENIED',
    )
    const job7 = await store.pulls.claim(
      p7.review.id,
      () => [remote.mountKey],
      (c) => c.endpoint === endpoint,
    )
    assert.ok(job7)
    assert.equal(job7.modelId, modelId)
    assert.equal(job7.credentialId, credentialId)
    assert.equal(job7.credentialVersion, 3)
    assert.ok(job7.secret)
    assert.equal(job7.context.pull.number, 7)
    assert.equal(job7.context.issue.number, 2)
    assert.equal(job7.context.pull.headSha, head7)
    assert.equal(job7.files.length, 2)
    assert.equal(job7.totalFiles, 2)
    assert.equal(job7.filesTruncated, false)
    assert.ok(job7.evidence.some((e) => e.kind === 'diff' && e.path === 'src/demo.ts'))
    assert.ok(job7.evidence.some((e) => e.kind === 'base' && e.path === 'src/demo.ts'))
    assert.equal((await read('/github/pulls/7')).latest.status, 'sending')

    const raw7 = JSON.stringify({
      summary: '修复登录读取逻辑；测试全部通过。',
      impact: '影响登录入口读取结果',
      issueAlignment: '实现 #2 的登录读取修复',
      requirements: ['读取登录状态正确'],
      findings: [
        {
          path: 'src/demo.ts',
          line: 2,
          risk: 'high',
          title: '高风险：返回值变更',
          detail: 'return 1 被改为 return 2',
          suggestion: '确认调用方并补充回归测试',
        },
        {
          path: 'tests/demo.test.ts',
          line: 1,
          risk: 'low',
          title: '断言不足',
          detail: '测试仅占位',
          suggestion: '补充边界断言',
        },
        { path: 'unknown.ts', line: 1, risk: 'low', title: '忽略', detail: '未知文件' },
      ],
      testGaps: ['未覆盖错误分支'],
      risks: ['调用方可能依赖旧返回值'],
      recommendation: 'approve',
      missing: [],
    })
    const meta7 = {
      pull: job7.context.pull,
      snapshot: job7.context.snapshot,
      issue: job7.context.issue,
      links: job7.context.links,
      files: job7.files,
      totalFiles: job7.totalFiles,
      filesTruncated: job7.filesTruncated,
    }
    const report7 = prReport(raw7, meta7)
    assert.equal(report7.source, 'model')
    assert.equal(report7.testsExecuted, 'not_run')
    assert.equal(report7.urgency, 'unknown')
    assert.equal(report7.recommendation, 'changes')
    assert.equal(report7.summary, '修复登录读取逻辑；')
    assert.equal(report7.testsChanged.includes('tests/demo.test.ts'), true)
    assert.equal(report7.issue.number, 2)
    assert.equal(report7.findings.length, 2)
    assert.equal(report7.findings[0].line, 2)
    assert.equal(report7.findings[0].excerpt.trim(), 'return 2')
    assert.ok(report7.warnings.some((w) => w.includes('测试执行声明')))
    assert.ok(report7.warnings.some((w) => w.includes('高风险')))
    assert.ok(report7.warnings.some((w) => w.includes('未知文件')))
    const cost7 = queued7.reserved
    await store.pulls.finish(
      p7.review.id,
      { cost: cost7, input: 120, output: 40, report: report7 },
      'sending',
    )
    const settled7 = (
      await client.query('SELECT held::text AS held,spent::text AS spent FROM ai_models WHERE id=$1', [
        modelId,
      ])
    ).rows[0]
    assert.equal(Number(settled7.held), 0)
    assert.equal(Number(settled7.spent), Number(cost7))
    const settledAttempt7 = (
      await client.query(
        'SELECT status,cost::text AS cost,input_tokens AS input,output_tokens AS output,reconciled FROM ai_attempts WHERE id=$1',
        [p7.review.id],
      )
    ).rows[0]
    assert.equal(settledAttempt7.status, 'settled')
    assert.equal(Number(settledAttempt7.cost), Number(cost7))
    assert.equal(settledAttempt7.input, 120)
    assert.equal(settledAttempt7.output, 40)
    assert.equal(settledAttempt7.reconciled, false)
    const detail7v1 = await read('/github/pulls/7')
    assert.equal(detail7v1.latest.id, p7.review.id)
    assert.equal(detail7v1.latest.version, 1)
    assert.equal(detail7v1.latest.status, 'done')
    assert.equal(detail7v1.latest.stale, false)
    assert.deepEqual(detail7v1.latest.staleReasons, [])
    assert.equal(detail7v1.latest.report.testsExecuted, 'not_run')
    assert.equal(detail7v1.latest.report.testsChanged.includes('tests/demo.test.ts'), true)
    assert.equal(detail7v1.latest.report.recommendation, 'changes')
    assert.equal(detail7v1.latest.report.issue.number, 2)
    assert.equal(detail7v1.latest.report.findings[0].line, 2)
    assert.equal(Number(detail7v1.latest.cost), Number(cost7))
    assert.equal(detail7v1.stale, false)
    const replay = await confirm(7, p7.review.id, { confirmed: true }, { 'idempotency-key': key7 })
    assert.equal(replay.statusCode, 202)
    assert.equal(replay.json().status, 'done')

    const noIssueEstimate = await estimate(8, { modelId })
    assert.equal(noIssueEstimate.statusCode, 200, noIssueEstimate.body)
    const p8 = noIssueEstimate.json()
    assert.equal(p8.context.issue, null)
    assert.equal(p8.context.pull.number, 8)
    assert.deepEqual(p8.context.links, [])
    assert.equal(p8.review.issueNumber, null)
    const pair8 = await Promise.all([
      confirm(8, p8.review.id, { confirmed: true }, headers()),
      confirm(8, p8.review.id, { confirmed: true }, headers()),
    ])
    assert.deepEqual(
      pair8.map((r) => r.statusCode).sort(),
      [202, 409],
    )
    const won8 = pair8.find((r) => r.statusCode === 202)
    const lost8 = pair8.find((r) => r.statusCode === 409)
    assert.equal(lost8.json().code, 'ESTIMATE_STALE')
    const queued8 = won8.json()
    assert.equal(queued8.status, 'queued')
    assert.equal(queued8.version, 1)
    const job8 = await store.pulls.claim(
      p8.review.id,
      () => [remote.mountKey],
      () => true,
    )
    assert.ok(job8)
    assert.equal(job8.context.issue, null)
    const report8 = prReport(
      JSON.stringify({
        summary: '重构简介',
        impact: '无行为变更',
        issueAlignment: '不应保留',
        requirements: ['不应保留'],
        findings: [],
        testGaps: [],
        risks: [],
        recommendation: 'approve',
        missing: [],
      }),
      {
        pull: job8.context.pull,
        snapshot: job8.context.snapshot,
        issue: job8.context.issue,
        links: job8.context.links,
        files: job8.files,
        totalFiles: job8.totalFiles,
        filesTruncated: job8.filesTruncated,
      },
    )
    assert.equal(report8.issue, null)
    assert.equal(report8.issueAlignment, '')
    assert.deepEqual(report8.requirements, [])
    assert.equal(report8.recommendation, 'approve')
    assert.equal(report8.testsExecuted, 'not_run')
    assert.deepEqual(report8.testsChanged, [])
    assert.ok(report8.warnings.some((w) => w.includes('未显式关联')))
    await store.pulls.finish(
      p8.review.id,
      { cost: queued8.reserved, input: 10, output: 5, report: report8 },
      'sending',
    )
    const detail8 = await read('/github/pulls/8')
    assert.equal(detail8.latest.id, p8.review.id)
    assert.equal(detail8.latest.status, 'done')
    assert.equal(detail8.latest.stale, false)
    assert.equal(detail8.latest.report.issue, null)
    assert.deepEqual(detail8.latest.report.testsChanged, [])

    const expireEstimate = await estimate(8, { modelId })
    assert.equal(expireEstimate.statusCode, 200, expireEstimate.body)
    const expireConfirm = await confirm(
      8,
      expireEstimate.json().review.id,
      { confirmed: true },
      headers(),
    )
    assert.equal(expireConfirm.statusCode, 202, expireConfirm.body)
    const queuedExpire = expireConfirm.json()
    assert.equal(queuedExpire.version, 2)
    await client.query("UPDATE pull_reviews SET expires=now()-interval '1 minute' WHERE id=$1", [
      queuedExpire.id,
    ])
    const expired = await store.pulls.expired()
    const expiredRow = expired.find((r) => r.id === queuedExpire.id)
    assert.ok(expiredRow)
    assert.equal(expiredRow.status, 'reserved')
    await store.pulls.finish(
      queuedExpire.id,
      { input: null, output: null, cost: '0', failure: 'EXPIRED' },
      'reserved',
    )
    const detail8Expired = await read('/github/pulls/8')
    assert.equal(detail8Expired.latest.id, queuedExpire.id)
    assert.equal(detail8Expired.latest.status, 'failed')
    assert.equal(detail8Expired.latest.failure, 'EXPIRED')
    assert.equal(Number(detail8Expired.latest.cost), 0)
    assert.equal(detail8Expired.latest.report, null)
    assert.equal(
      Number(
        (await client.query('SELECT held::text AS held FROM ai_models WHERE id=$1', [modelId])).rows[0]
          .held,
      ),
      0,
    )

    head7 = '6'.repeat(40)
    return7 = '3'
    updated7 = '2026-02-06T00:00:00Z'
    const secondSyncKey = headers()
    const acceptedSecond = await syncPulls(secondSyncKey)
    assert.equal(acceptedSecond.statusCode, 202, acceptedSecond.body)
    assert.equal(await runGithub(store.github, pullTransport), true)
    const detail7Stale = await read('/github/pulls/7')
    assert.equal(detail7Stale.headSha, head7)
    assert.equal(detail7Stale.latest.id, p7.review.id)
    assert.equal(detail7Stale.latest.stale, true)
    assert.deepEqual(detail7Stale.latest.staleReasons, ['HEAD_CHANGED'])
    assert.equal(detail7Stale.latest.report.summary, '修复登录读取逻辑；')
    const listedStale = (await read('/github/pulls')).items.find((p) => p.number === 7)
    assert.equal(listedStale.stale, true)
    assert.deepEqual(listedStale.staleReasons, ['HEAD_CHANGED'])

    const secondEstimate = await estimate(7, { modelId, issueNumber: 2 })
    assert.equal(secondEstimate.statusCode, 200, secondEstimate.body)
    const p7v2 = secondEstimate.json()
    assert.equal(p7v2.context.pull.headSha, head7)
    assert.ok(p7v2.evidence.some((e) => e.kind === 'diff' && e.excerpt.includes('return 3')))
    const key7v2 = randomUUID()
    const confirmedV2 = await confirm(
      7,
      p7v2.review.id,
      { confirmed: true },
      { 'idempotency-key': key7v2 },
    )
    assert.equal(confirmedV2.statusCode, 202, confirmedV2.body)
    assert.equal(confirmedV2.json().version, 2)
    assert.equal(confirmedV2.json().status, 'queued')
    const job7v2 = await store.pulls.claim(
      p7v2.review.id,
      () => [remote.mountKey],
      () => true,
    )
    assert.ok(job7v2)
    const report7v2 = prReport(
      JSON.stringify({
        summary: '更新读取返回值',
        impact: '影响登录读取',
        issueAlignment: '符合 #2',
        requirements: ['读取登录状态'],
        findings: [
          {
            path: 'src/demo.ts',
            line: 2,
            risk: 'low',
            title: '返回值变化',
            detail: 'return 3',
            suggestion: '核对调用方',
          },
        ],
        testGaps: [],
        risks: [],
        recommendation: 'approve',
        missing: [],
      }),
      {
        pull: job7v2.context.pull,
        snapshot: job7v2.context.snapshot,
        issue: job7v2.context.issue,
        links: job7v2.context.links,
        files: job7v2.files,
        totalFiles: job7v2.totalFiles,
        filesTruncated: job7v2.filesTruncated,
      },
    )
    assert.equal(report7v2.recommendation, 'approve')
    assert.equal(report7v2.findings[0].excerpt.trim(), 'return 3')
    await store.pulls.finish(
      p7v2.review.id,
      { cost: confirmedV2.json().reserved, input: 130, output: 45, report: report7v2 },
      'sending',
    )
    const detail7v2 = await read('/github/pulls/7')
    assert.equal(detail7v2.latest.id, p7v2.review.id)
    assert.equal(detail7v2.latest.version, 2)
    assert.equal(detail7v2.latest.status, 'done')
    assert.equal(detail7v2.latest.stale, false)
    assert.deepEqual(detail7v2.latest.staleReasons, [])
    const oldV1 = detail7v2.reviews.find((r) => r.version === 1)
    assert.ok(oldV1)
    assert.equal(oldV1.stale, true)
    assert.deepEqual(oldV1.staleReasons, ['HEAD_CHANGED'])
    assert.equal(oldV1.report.summary, '修复登录读取逻辑；')

    await client.query(
      "UPDATE github_issues SET body='changed after review' WHERE workspace_id=$1 AND repo_id=$2 AND number=2",
      [workspaceId, repoId],
    )
    const detail7Issue = await read('/github/pulls/7')
    assert.equal(detail7Issue.latest.stale, true)
    assert.deepEqual(detail7Issue.latest.staleReasons, ['ISSUE_CHANGED'])
    await client.query(
      'UPDATE github_issues SET body=$3 WHERE workspace_id=$1 AND repo_id=$2 AND number=2',
      [workspaceId, repoId, originalIssueBody],
    )
    const detail7Restored = await read('/github/pulls/7')
    assert.equal(detail7Restored.latest.stale, false)
    assert.deepEqual(detail7Restored.latest.staleReasons, [])

    merged7 = true
    updated7 = '2026-02-07T00:00:00Z'
    const thirdSyncKey = headers()
    const acceptedThird = await syncPulls(thirdSyncKey)
    assert.equal(acceptedThird.statusCode, 202, acceptedThird.body)
    assert.equal(await runGithub(store.github, pullTransport), true)
    const detail7Merged = await read('/github/pulls/7')
    assert.equal(detail7Merged.state, 'closed')
    assert.equal(detail7Merged.merged, true)
    assert.equal(detail7Merged.headSha, head7)
    assert.equal(detail7Merged.mergeBaseSha, '4'.repeat(40))
    assert.equal(detail7Merged.files.length, 2)
    assert.equal(detail7Merged.latest.id, p7v2.review.id)
    assert.equal(detail7Merged.latest.stale, true)
    assert.deepEqual(detail7Merged.latest.staleReasons, ['PR_MERGED'])
    const merged7Estimate = await estimate(7, { modelId, issueNumber: 2 })
    assert.equal(merged7Estimate.statusCode, 409)
    assert.equal(merged7Estimate.json().code, 'PR_MERGED')

    const reviewer = (
      await client.query("SELECT id FROM users WHERE login='issue-test-admin'")
    ).rows[0]
    assert.ok(reviewer)
    const delegateScope = { workspaceId, userId: reviewer.id, repoId, keys: [remote.mountKey] }
    assert.ok((await store.pulls.list(delegateScope)).items.length >= 4)
    await assert.rejects(
      store.pulls.list({ ...delegateScope, keys: ['other'] }),
      (e) => e && e.code === 'FORBIDDEN',
    )
    await client.query("UPDATE members SET role='viewer' WHERE workspace_id=$1 AND user_id=$2", [
      workspaceId,
      reviewer.id,
    ])
    await assert.rejects(
      store.pulls.list(delegateScope),
      (e) => e && e.code === 'FORBIDDEN',
    )
    await client.query("UPDATE members SET role='admin' WHERE workspace_id=$1 AND user_id=$2", [
      workspaceId,
      reviewer.id,
    ])
    await client.query('UPDATE members SET revoked_at=now() WHERE workspace_id=$1 AND user_id=$2', [
      workspaceId,
      reviewer.id,
    ])
    await assert.rejects(
      store.pulls.list(delegateScope),
      (e) => e && e.code === 'FORBIDDEN',
    )
    await client.query('UPDATE members SET revoked_at=null WHERE workspace_id=$1 AND user_id=$2', [
      workspaceId,
      reviewer.id,
    ])
    assert.ok(calls.every((c) => c.method === 'GET'))
  } finally {
    if (originalEndpoints === undefined) delete process.env.MEROWL_AI_ENDPOINTS
    else process.env.MEROWL_AI_ENDPOINTS = originalEndpoints
    if (originalKey === undefined) delete process.env.MEROWL_AI_KEY_FILE
    else process.env.MEROWL_AI_KEY_FILE = originalKey
    unlinkSync(keyFile)
    rmdirSync(keyDir)
  }
}
