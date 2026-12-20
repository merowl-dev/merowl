import { expect, test } from 'vitest'
import { createApp } from './src/app'

test('仅报告 API 存活，不推断其他服务健康', async () => {
  const app = await createApp()
  try {
    await app.init()
    const res = await app.inject({ method: 'GET', url: '/api/health/live' })
    expect(res.statusCode).toBe(200)
    expect(res.json()).toEqual({ service: 'merowl-api', status: 'ok' })
  } finally {
    await app.close()
  }
})
