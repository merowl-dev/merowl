import { test, expect } from 'vitest'
import { applyTemplate, portable, splitTerms } from './src/bot-tools'
import { botConfig, templateInput } from '../../packages/contracts/src/bots'
test('模板只传行为，应用后清空仓库、模型、授权及自动模式', () => {
  const id = '12345678-1234-4321-8123-123456789abc'
  const b = botConfig.parse({
    role: 'review',
    tone: '专业',
    name: '专用实例',
    avatar: 'book',
    duties: '评审',
    prompt: '指出缺失证据',
    mode: 'auto',
    enabled: true,
    modelId: id,
    repoIds: [id],
    budget: 500,
    permissions: { ask: true, analysis: true, knowledge: true, remote: true, comment: true, label: true },
  })
  const doc = templateInput.parse(portable(b))
  expect(JSON.stringify(doc)).not.toContain(id)
  expect(templateInput.safeParse({ ...doc, secret: 'private' }).success).toBe(false)
  expect(
    templateInput.safeParse({ ...doc, config: { ...doc.config, prompt: '-----BEGIN PRIVATE KEY-----' } })
      .success,
  ).toBe(false)
  const result = applyTemplate(doc, b)
  expect(result).toMatchObject({
    enabled: false,
    name: '',
    mode: 'observe',
    modelId: '',
    repoIds: [],
    budget: 0,
    permissions: { remote: false, comment: false, label: false },
  })
  expect(splitTerms('bug,bug， 修复')).toEqual(['bug', '修复'])
})
