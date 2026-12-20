import OpenAI from 'openai'
import { resolve } from 'node:path'
import { readFile } from 'node:fs/promises'
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'

export function endpoints() {
  const localNames = ['127.0.0.1', 'localhost', '[::1]']
  const list = process.env.MEROWL_AI_ENDPOINTS || 'http://127.0.0.1:11434/v1,http://127.0.0.1:1234/v1'
  return [
    ...new Set(
      list
        .split(',')
        .map((x) => x.trim().replace(/\/+$/, ''))
        .filter(Boolean),
    ),
  ]
    .map((value) => {
      const u = new URL(value),
        local = localNames.includes(u.hostname)
      if (
        u.username ||
        u.password ||
        u.search ||
        u.hash ||
        !u.pathname.endsWith('/v1') ||
        u.href !== value ||
        !(u.protocol === 'https:' || (local && u.protocol === 'http:'))
      )
        throw Error('ENDPOINT_CONFIG')
      return { url: value, local }
    })
    .filter((e) => e.local || process.env.MEROWL_AI_ALLOW_REMOTE === '1')
}
export function approved(endpoint: string) {
  const match = endpoints().find((e) => e.url === endpoint)
  if (!match) throw Error('ENDPOINT_DENIED')
  return match
}
async function master() {
  const file =
    process.env.MEROWL_AI_KEY_FILE ??
    (process.env.NODE_ENV !== 'production' ? resolve(__dirname, '../../../.secrets/ai-key') : undefined)
  if (!file) throw Error('KEY_UNAVAILABLE')
  const raw = (await readFile(file, 'utf8')).trim()
  if (!/^[a-f0-9]{64}$/i.test(raw)) throw Error('KEY_UNAVAILABLE')
  return Buffer.from(raw, 'hex')
}
export async function seal(value: string, context: string) {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', await master(), iv)
  cipher.setAAD(Buffer.from(context))
  return Buffer.concat([iv, cipher.update(value, 'utf8'), cipher.final(), cipher.getAuthTag()]).toString(
    'base64',
  )
}
export async function unseal(value: string, context: string) {
  const bytes = Buffer.from(value, 'base64')
  const cipher = createDecipheriv('aes-256-gcm', await master(), bytes.subarray(0, 12))
  cipher.setAAD(Buffer.from(context))
  cipher.setAuthTag(bytes.subarray(-16))
  return Buffer.concat([cipher.update(bytes.subarray(12, -16)), cipher.final()]).toString('utf8')
}
export function gateway(endpoint: string, key?: string) {
  approved(endpoint)
  // 显式覆盖 SDK 环境变量，禁止重定向、隐式凭证与自动重试。
  const client = new OpenAI({
    logLevel: 'off',
    baseURL: endpoint,
    apiKey: key || 'local-no-key',
    organization: null,
    project: null,
    maxRetries: 0,
    timeout: 120000,
    fetch: async (url, options) => {
      const target = String(url)
      if (target !== endpoint + '/models' && target !== endpoint + '/chat/completions')
        throw Error('ENDPOINT_DENIED')
      const headers = new Headers(options?.headers)
      if (!key) headers.delete('Authorization')
      return fetch(target, { ...options, headers, redirect: 'error' })
    },
  })
  return {
    async list() {
      const page = await client.models.list({ timeout: 8000 })
      return page.data.map((m) => m.id).slice(0, 100)
    },
    async complete(model: string, system: string, content: string, maxTokens: number, structured = false) {
      const result = await client.chat.completions.create({
        model,
        temperature: 0,
        max_tokens: maxTokens,
        stream: false,
        ...(structured ? { response_format: { type: 'json_object' as const } } : {}),
        messages: [
          { role: 'system', content: system },
          { role: 'user', content },
        ],
      })
      const item = result.choices[0]
      const text = item?.message?.content?.trim()
      return {
        text: item?.finish_reason === 'stop' && text ? text : null,
        input: result.usage?.prompt_tokens ?? null,
        output: result.usage?.completion_tokens ?? null,
      }
    },
  }
}
