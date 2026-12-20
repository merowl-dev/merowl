import { test, expect, vi, afterEach } from 'vitest'
import { endpoints, approved, gateway, unseal, seal } from './src'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})
test('外部服务必须由部署者授权且地址完全匹配', () => {
  vi.stubEnv('MEROWL_AI_ENDPOINTS', 'http://127.0.0.1:1234/v1,https://model.example/v1')
  vi.stubEnv('MEROWL_AI_ALLOW_REMOTE', '0')
  expect(endpoints()).toHaveLength(1)
  expect(() => approved('https://model.example/v1')).toThrow()
  vi.stubEnv('MEROWL_AI_ALLOW_REMOTE', '1')
  expect(approved('https://model.example/v1').local).toBe(false)
  expect(() => approved('https://other.example/v1')).toThrow()
  vi.stubEnv('MEROWL_AI_ENDPOINTS', 'http://model.example/v1')
  expect(() => endpoints()).toThrow()
})
test('密钥密文绑定空间与模型，不能换上下文解密', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'merowl-key-'))
  try {
    const key = randomBytes(32).toString('hex')
    writeFileSync(join(dir, 'key'), randomBytes(32).toString('hex'))
    vi.stubEnv('MEROWL_AI_KEY_FILE', join(dir, 'key'))
    const stored = await seal(key, 'a')
    expect(stored).not.toContain(key)
    expect(await unseal(stored, 'a')).toBe(key)
    await expect(unseal(stored, 'b')).rejects.toThrow()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
test('兼容网关只请求指定地址，不重试、不携带宿主默认密钥', async () => {
  vi.stubEnv('MEROWL_AI_ENDPOINTS', 'http://127.0.0.1:9999/v1')
  vi.stubEnv('OPENAI_API_KEY', randomBytes(32).toString('hex'))
  const fake = vi.fn(async (url: string, init: RequestInit) => {
    expect(String(url)).toBe('http://127.0.0.1:9999/v1/chat/completions')
    expect(new Headers(init.headers).has('authorization')).toBe(false)
    expect(init.redirect).toBe('error')
    return Response.json({
      choices: [{ message: { content: '答案 [E1]' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 11, completion_tokens: 3 },
    })
  })
  vi.stubGlobal('fetch', fake)
  const result = await gateway('http://127.0.0.1:9999/v1').complete('demo', 'guide', 'prompt', 32)
  expect(result).toEqual({ text: '答案 [E1]', input: 11, output: 3 })
  expect(fake).toHaveBeenCalledTimes(1)
})
