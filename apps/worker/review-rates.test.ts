import { test, expect } from 'vitest'
import { reviewRates } from './src/investigate'

test('独立复核使用绑定模型价格，旧记录回退零费率', () => {
  const run = { input: '2', output: '3', question: 'x' }
  expect(reviewRates(run)).toBe(run)
  expect(reviewRates(run, { input: '0', output: '0' })).toEqual({ ...run, input: '0', output: '0' })
  expect(reviewRates(run, {})).toEqual({ ...run, input: '0', output: '0' })
  expect(reviewRates(run, { input: '7.5', output: '15' })).toEqual({
    ...run,
    input: '7.5',
    output: '15',
  })
})
