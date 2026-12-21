import { test, expect } from 'vitest'
import { eventPlan } from './src'
const rules = {
  events: ['issues.opened', 'pull_request.opened'],
  includeLabels: ['bug'],
  excludeLabels: ['skip'],
  keywords: ['订单'],
  branches: ['main'],
  ignoreDrafts: true,
}
const bot = {
  enabled: true,
  mode: 'auto',
  permissions: { analysis: true, comment: true, label: false },
  rules,
}
const event = {
  event: 'issues.opened',
  title: '订单异常',
  labels: ['BUG'],
  branch: '',
  draft: false,
  fromBot: false,
}
test('标签允许和关键词同时命中，排除优先且永不写平台', () => {
  expect(eventPlan(bot, event)).toMatchObject({
    matched: true,
    comment: '自动执行意向',
    label: '未授权',
    platformWrites: false,
  })
  for (const patch of [
    { title: '未命中' },
    { labels: [] },
    { fromBot: true },
    { event: 'issue_comment.created' },
  ])
    expect(eventPlan(bot, { ...event, ...patch }).matched).toBe(false)
  expect(eventPlan({ ...bot, enabled: false }, event).matched).toBe(false)
  expect(eventPlan({ ...bot, rules: undefined }, event).matched).toBe(false)
})
test('Issue 同时命中允许和排除标签时只报告排除原因，标签顺序不影响结果', () => {
  expect(eventPlan(bot, event)).toMatchObject({ matched: true, reasons: [] })
  for (const labels of [['bug', 'skip'], ['skip', 'bug']]) {
    expect(eventPlan(bot, { ...event, labels })).toMatchObject({
      matched: false,
      reasons: ['命中排除标签'],
      platformWrites: false,
    })
  }
})
test('仅 PR 过滤目标分支和草稿，模式限制动作预览', () => {
  const pr = { ...event, event: 'pull_request.opened', branch: 'main' }
  expect(eventPlan(bot, { ...pr, draft: true }).matched).toBe(false)
  expect(eventPlan(bot, { ...pr, branch: 'dev' }).matched).toBe(false)
  expect(eventPlan({ ...bot, mode: 'observe' }, pr).comment).toBe('仅预览')
  expect(eventPlan({ ...bot, mode: 'assist' }, pr).comment).toBe('等待审批')
})
