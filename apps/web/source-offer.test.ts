import { test, expect } from 'vitest'
import { sourceOffer } from './src/source-offer'
test('源码入口只接受公开的 HTTPS 路径，不嵌入凭证或临时查询令牌', () => {
  expect(sourceOffer('')).toBeUndefined()
  expect(sourceOffer('https://example.org/source/v1.zip')).toBe('https://example.org/source/v1.zip')
  for (const value of [
    'http://example.org',
    'javascript:void(0)',
    'https://name@example.org/',
    'https://example.org/?token=example',
  ])
    expect(() => sourceOffer(value)).toThrow()
})
