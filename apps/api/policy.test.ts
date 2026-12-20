import { test, expect } from 'vitest'
import { browserPolicy } from './src/auth'
test('开发 HTTP 只允许环回入口，生产 HTTPS 严格匹配来源', () => {
  expect(browserPolicy('http://localhost:5173', true).http).toBe(true)
  expect(browserPolicy('https://merowl.example', false).http).toBe(false)
  for (const bad of [
    'http://localhost:5173.evil',
    'http://192.0.2.1:5173',
    'http://merowl.example',
    'https://merowl.example/path',
    'https://merowl.example/',
  ])
    expect(() => browserPolicy(bad, true)).toThrow()
  expect(() => browserPolicy('http://127.0.0.1:8080', false)).toThrow()
})
