import { test, expect } from 'vitest'
import { botSystem, phaseQuote } from './src'
import { botConfig } from '../contracts/src/bots'
const bot = { role: 'custom', tone: '简洁', duties: '核对订单', prompt: '列出影响范围' }
test('机器人提示进入报价，保留系统输出及安全规则', () => {
  const rates = { input: '1', output: '1' }
  expect(botSystem('只读', null)).toBe('只读')
  expect(botSystem('只读', bot).endsWith('只读')).toBe(true)
  for (const phase of ['plan', 'report'] as const) {
    const q = phaseQuote(phase, 'test', [], { ...rates, bot })
    expect(q.ceiling).toBeGreaterThan(phaseQuote(phase, 'test', [], rates).ceiling)
  }
})
test('机器人默认观察，拒绝重复仓库与越权动作', () => {
  const id = '12345678-1234-4321-8123-123456789abc'
  const d = {
    ...bot,
    name: '演示助手',
    avatar: 'owl',
    budget: 0,
    modelId: id,
    repoIds: [id],
    enabled: true,
    permissions: { ask: true, analysis: true, knowledge: true, remote: false, label: false, comment: false },
  }
  expect(botConfig.parse(d).mode).toBe('observe')
  expect(botConfig.safeParse({ ...d, repoIds: [id, id] }).success).toBe(false)
  expect(botConfig.safeParse({ ...d, permissions: { ...d.permissions, push: true } }).success).toBe(false)
})
