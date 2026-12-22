import { test, expect } from 'vitest'
import { generateKeyPairSync } from 'node:crypto'
import { mkdtempSync, writeFileSync, unlinkSync, rmdirSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { tokenManager, githubReader } from './src/github'
const remote = { fullName: 'demo/repo', remoteId: '123', mountKey: 'demo' }
const grant = { appId: '1', installation: '22', grantId: 'test' }
test('安装令牌按仓库与授权隔离，并发复用、临期刷新和 401 后仅重试一次', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'merowl-key-')),
    file = join(dir, 'key.pem')
  const env = {
    MEROWL_GITHUB_PRIVATE_KEY_FILE: file,
    MEROWL_GITHUB_APP_ID: '1',
    MEROWL_GITHUB_CLIENT_ID: 'test-client',
  }
  const old = { ...process.env }
  try {
    writeFileSync(
      file,
      generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ format: 'pem', type: 'pkcs8' }),
      { mode: 0o600 },
    )
    Object.assign(process.env, env)
    let now = Date.now(),
      calls = 0
    const manager = tokenManager(
      async (url, init) => {
        expect(String(url)).toBe('https://api.github.com/app/installations/22/access_tokens')
        expect(JSON.parse(String(init?.body))).toEqual({
          repository_ids: [123],
          permissions: { issues: 'read' },
        })
        calls++
        return Response.json({
          token: 'synthetic',
          expires_at: new Date(now + 3600000).toISOString(),
          permissions: { issues: 'read', metadata: 'read' },
          repositories: [{ id: 123 }],
        })
      },
      () => now,
    )
    await Promise.all([manager.get(grant, remote), manager.get(grant, remote)])
    expect(calls).toBe(1)
    now += 3550000
    await manager.get(grant, remote)
    expect(calls).toBe(2)
    await manager.get({ ...grant, grantId: 'other' }, remote)
    expect(calls).toBe(3)
    let attempts = 0
    const reader = githubReader(
      remote,
      grant,
      async () => {
        attempts++
        return new Response(null, { status: 401 })
      },
      manager,
    )
    await expect(reader.verify()).rejects.toThrow('GITHUB_DENIED')
    expect(attempts).toBe(2)
    expect(calls).toBe(4)
  } finally {
    for (const key of Object.keys(env))
      if (old[key] === undefined) delete process.env[key]
      else process.env[key] = old[key]
    unlinkSync(file)
    rmdirSync(dir)
  }
})
test('公开试点拒绝私有仓库与错配 ID', async () => {
  for (const meta of [
    { id: 123, private: true },
    { id: 456, private: false },
  ])
    await expect(
      githubReader(remote, undefined, async () =>
        Response.json({ ...meta, full_name: remote.fullName }),
      ).verify(),
    ).rejects.toThrow('SOURCE_DENIED')
})
test('PR 同步令牌按 pull_requests 范围申请只读权限并隔离缓存', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'merowl-key-')),
    file = join(dir, 'key.pem')
  const env = {
    MEROWL_GITHUB_PRIVATE_KEY_FILE: file,
    MEROWL_GITHUB_APP_ID: '1',
    MEROWL_GITHUB_CLIENT_ID: 'test-client',
  }
  const old = { ...process.env }
  try {
    writeFileSync(
      file,
      generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ format: 'pem', type: 'pkcs8' }),
      { mode: 0o600 },
    )
    Object.assign(process.env, env)
    const now = Date.now()
    const bodies: unknown[] = []
    const expires = new Date(now + 3600000).toISOString()
    const manager = tokenManager(
      async (_url, init) => {
        const body = JSON.parse(String(init?.body))
        bodies.push(body)
        return Response.json({
          token: 'fixture',
          expires_at: expires,
          permissions: { pull_requests: 'read', metadata: 'read' },
          repositories: [{ id: 123 }],
        })
      },
      () => now,
      'write',
      'pull_requests',
    )
    await manager.get(grant, remote)
    await manager.get(grant, remote)
    expect(bodies).toEqual([{ repository_ids: [123], permissions: { pull_requests: 'read' } }])
    const denied = tokenManager(
      async () =>
        Response.json({
          token: 'wrong-scope',
          expires_at: expires,
          permissions: { issues: 'read', metadata: 'read' },
          repositories: [{ id: 123 }],
        }),
      () => now,
      'read',
      'pull_requests',
    )
    await expect(denied.get(grant, remote)).rejects.toThrow('TOKEN_SCOPE')
    const write = tokenManager(
      async () =>
        Response.json({
          token: 'write-scope',
          expires_at: expires,
          permissions: { pull_requests: 'write', metadata: 'read' },
          repositories: [{ id: 123 }],
        }),
      () => now,
      'read',
      'pull_requests',
    )
    await expect(write.get(grant, remote)).rejects.toThrow('TOKEN_SCOPE')
  } finally {
    for (const key of Object.keys(env))
      if (old[key] === undefined) delete process.env[key]
      else process.env[key] = old[key]
    unlinkSync(file)
    rmdirSync(dir)
  }
})
test('PR 同步解析显式关联、截断补丁并容忍单个 PR 比较失败', async () => {
  const base = 'a'.repeat(40),
    h5 = 'b'.repeat(40),
    h6 = 'c'.repeat(40),
    h4 = 'd'.repeat(40),
    mb = 'e'.repeat(40)
  const calls: string[] = []
  const pull = (number: number, state: 'open' | 'closed', title: string, body: string | null, head: string, extra = {}) => ({
    number,
    state,
    title,
    body,
    user: { login: 'dev' },
    updated_at: '2026-02-01T00:00:00Z',
    base: { ref: 'main', sha: base },
    head: { ref: 'topic', sha: head },
    ...extra,
  })
  const transport: typeof fetch = async (url, init) => {
    calls.push(String(url))
    expect((init?.headers as Record<string, string> | undefined)?.Authorization).toBeUndefined()
    const u = new URL(String(url))
    if (u.pathname === '/repos/demo/repo') return Response.json({ id: 123, full_name: 'demo/repo', private: false })
    if (u.pathname === '/repos/demo/repo/pulls')
      return Response.json([
        pull(5, 'open', 'Fix #2 login', 'Closes #2; see #3', h5),
        pull(6, 'open', 'Refactor', null, h6),
        pull(4, 'closed', 'Old', 'Resolves #9', h4, {
          merged_at: '2026-01-30T00:00:00Z',
          draft: true,
        }),
      ])
    if (u.pathname === `/repos/demo/repo/compare/${base}...${h5}`)
      return Response.json({
        merge_base_commit: { sha: mb },
        files: [
          {
            filename: 'src/demo.ts',
            previous_filename: null,
            status: 'modified',
            additions: 1,
            deletions: 0,
            changes: 1,
            patch: '@@ -1 +1 @@\n+' + 'x'.repeat(3100) + '\u0000',
          },
          {
            filename: 'bad\npath',
            status: 'added',
            additions: 1,
            deletions: 0,
            changes: 1,
            patch: null,
          },
        ],
      })
    if (u.pathname === `/repos/demo/repo/compare/${base}...${h6}`)
      return new Response(null, { status: 500 })
    throw Error('unexpected ' + u.pathname)
  }
  const result = await githubReader(remote, undefined, transport).pulls(async () => true)
  expect(result.remaining).toBeNull()
  expect(result.expires).toBeNull()
  const by = new Map(result.pulls.map((p) => [p.number, p]))
  expect(by.get(5)).toMatchObject({
    state: 'open',
    merged: false,
    mergeBaseSha: mb,
    totalFiles: 2,
    filesTruncated: true,
    compareError: null,
    links: [
      { issueNumber: 2, relation: 'fixes', source: 'title' },
      { issueNumber: 3, relation: 'refs', source: 'body' },
    ],
  })
  expect(by.get(5)?.files).toHaveLength(1)
  expect(by.get(5)?.files[0]).toMatchObject({
    path: 'src/demo.ts',
    previousPath: null,
    truncated: true,
  })
  expect(by.get(5)?.files[0]?.patch).toHaveLength(3000)
  expect(by.get(5)?.files[0]?.patch).not.toContain('\u0000')
  expect(by.get(6)).toMatchObject({
    mergeBaseSha: null,
    compareError: 'COMPARE_UNAVAILABLE',
    files: [],
  })
  expect(by.get(4)).toMatchObject({
    state: 'closed',
    merged: true,
    draft: true,
    mergeBaseSha: null,
    files: [],
    links: [{ issueNumber: 9, relation: 'fixes', source: 'body' }],
  })
  expect(calls.filter((u) => u.includes('/compare/'))).toHaveLength(2)
})
test('PR 差异只比较最近 10 个开放 PR，其余标记限额', async () => {
  const base = 'a'.repeat(40)
  const pulls = Array.from({ length: 12 }, (_, i) => ({
    number: i + 1,
    state: 'open',
    title: 'PR ' + (i + 1),
    body: null,
    user: null,
    updated_at: '2026-02-01T00:00:00Z',
    base: { ref: 'main', sha: base },
    head: { ref: 'h' + i, sha: (i + 1).toString(16).padStart(40, '0') },
  }))
  let compares = 0
  const transport: typeof fetch = async (url) => {
    const u = new URL(String(url))
    if (u.pathname === '/repos/demo/repo') return Response.json({ id: 123, full_name: 'demo/repo', private: false })
    if (u.pathname === '/repos/demo/repo/pulls') return Response.json(pulls)
    if (u.pathname.includes('/compare/')) {
      compares++
      return Response.json({ merge_base_commit: { sha: 'f'.repeat(40) } })
    }
    throw Error('unexpected ' + u.pathname)
  }
  const result = await githubReader(remote, undefined, transport).pulls(async () => true)
  expect(compares).toBe(10)
  expect(result.pulls).toHaveLength(12)
  expect(
    result.pulls
      .slice(0, 10)
      .every((p) => p.mergeBaseSha === 'f'.repeat(40) && p.compareError === null && p.files.length === 0),
  ).toBe(true)
  expect(
    result.pulls.slice(10).every((p) => p.mergeBaseSha === null && p.compareError === 'COMPARE_LIMIT'),
  ).toBe(true)
})
test('PR 比较遇到额度耗尽时中断整次同步', async () => {
  const base = 'a'.repeat(40)
  const transport: typeof fetch = async (url) => {
    const u = new URL(String(url))
    if (u.pathname === '/repos/demo/repo') return Response.json({ id: 123, full_name: 'demo/repo', private: false })
    if (u.pathname === '/repos/demo/repo/pulls')
      return Response.json([
        {
          number: 1,
          state: 'open',
          title: 'PR',
          body: null,
          user: null,
          updated_at: '2026-02-01T00:00:00Z',
          base: { ref: 'main', sha: base },
          head: { ref: 'h', sha: 'b'.repeat(40) },
        },
      ])
    if (u.pathname.includes('/compare/'))
      return new Response(null, { status: 403, headers: { 'x-ratelimit-remaining': '0' } })
    throw Error('unexpected ' + u.pathname)
  }
  await expect(githubReader(remote, undefined, transport).pulls(async () => true)).rejects.toThrow(
    'RATE_LIMIT',
  )
})
