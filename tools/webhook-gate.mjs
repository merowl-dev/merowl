// 临时隧道仅连接此进程，不得直接指向 Web、API 或数据库。
import { createServer } from 'node:http'
import { createHmac, timingSafeEqual } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { isAbsolute, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
export function webhookGate(secret, send = fetch) {
  if (secret.length < 32) throw Error('需要至少 32 字符的专用 Webhook 密钥')
  const path = '/api/v1/github/webhook'
  const server = createServer(
    { requestTimeout: 12000, headersTimeout: 8000, maxHeaderSize: 8192 },
    async (req, res) => {
      const finish = (n) => {
        res.writeHead(n, { 'Cache-Control': 'no-store', Connection: 'close' })
        res.end()
      }
      if (req.method !== 'POST' || req.url !== path) return finish(404)
      const sig = req.headers['x-hub-signature-256'],
        delivery = req.headers['x-github-delivery'],
        event = req.headers['x-github-event']
      if (
        !/^application\/json(?:;|$)/i.test(req.headers['content-type'] ?? '') ||
        typeof sig !== 'string' ||
        !/^sha256=[a-f0-9]{64}$/.test(sig) ||
        typeof event !== 'string' ||
        ![
          'ping',
          'installation',
          'installation_repositories',
          'issues',
          'issue_comment',
          'pull_request',
        ].includes(event) ||
        typeof delivery !== 'string' ||
        !/^[a-f0-9-]{36}$/i.test(delivery)
      )
        return finish(403)
      try {
        const parts = []
        let bytes = 0
        for await (const part of req) {
          bytes += part.length
          if (bytes > 262144) return finish(413)
          parts.push(part)
        }
        const body = Buffer.concat(parts)
        if (
          !timingSafeEqual(
            createHmac('sha256', secret).update(body).digest(),
            Buffer.from(sig.slice(7), 'hex'),
          )
        )
          return finish(403)
        const response = await send('http://127.0.0.1:3000' + path, {
          method: 'POST',
          body,
          redirect: 'error',
          signal: AbortSignal.timeout(7000),
          headers: {
            'content-type': 'application/json',
            'x-github-event': event,
            'x-github-delivery': delivery,
            'x-hub-signature-256': sig,
          },
        })
        console.log(new Date().toISOString(), event, delivery, response.status)
        return finish(response.ok ? 204 : 502)
      } catch {
        return finish(502)
      }
    },
  )
  server.maxConnections = 16
  return server
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const file = process.env.MEROWL_GITHUB_WEBHOOK_SECRET_FILE
  if (!file || !isAbsolute(file)) throw Error('请配置绝对路径 MEROWL_GITHUB_WEBHOOK_SECRET_FILE')
  const gate = webhookGate(readFileSync(file, 'utf8').trim())
  gate.listen(18321, '127.0.0.1', () => console.log('Merowl Webhook gate ready'))
  if (!process.argv.includes('--persistent'))
    setTimeout(
      () => {
        gate.close()
        gate.closeAllConnections()
      },
      30 * 60 * 1000,
    ).unref()
}
