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
