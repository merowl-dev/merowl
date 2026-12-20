export interface EventRule {
  events: string[]
  includeLabels: string[]
  excludeLabels: string[]
  keywords: string[]
  branches: string[]
  ignoreDrafts: boolean
}
export interface EventSample {
  event: string
  title: string
  labels: string[]
  branch: string
  draft: boolean
  fromBot: boolean
}
type Policy = {
  enabled: boolean
  mode: string
  permissions: { analysis: boolean; comment: boolean; label: boolean }
  rules?: EventRule
}
const norm = (s: string) => s.normalize('NFKC').trim().toLowerCase()
export function eventPlan(bot: Policy, e: EventSample) {
  const rules = bot.rules,
    pr = e.event.startsWith('pull_request.')
  const reasons: string[] = []
  const labels = e.labels.map(norm)
  if (!bot.enabled) reasons.push('机器人已停用')
  if (!bot.permissions.analysis) reasons.push('未开启问题分析')
  if (e.fromBot) reasons.push('忽略机器人事件')
  if (!rules?.events.includes(e.event)) reasons.push('未订阅此事件')
  if (rules) {
    if (pr && e.draft && rules.ignoreDrafts) reasons.push('跳过草稿 PR')
    if (rules.excludeLabels.some((l) => labels.includes(norm(l)))) reasons.push('命中排除标签')
    if (rules.includeLabels.length && !rules.includeLabels.some((l) => labels.includes(norm(l))))
      reasons.push('未命中允许标签')
    if (rules.keywords.length && !rules.keywords.some((k) => norm(e.title).includes(norm(k))))
      reasons.push('未命中标题关键词')
    if (pr && rules.branches.length && !rules.branches.includes(e.branch)) reasons.push('目标分支不匹配')
  }
  const matched = !reasons.length
  const action = (granted: boolean) =>
    !matched
      ? '跳过'
      : !granted
        ? '未授权'
        : bot.mode === 'observe'
          ? '仅预览'
          : bot.mode === 'assist'
            ? '等待审批'
            : '自动执行意向'
  return {
    reply:
      matched && bot.permissions.comment
        ? pr
          ? '已收到本次变更，待核对影响范围和回归风险。'
          : '已收到反馈，待核对复现条件与相关代码。'
        : null,
    suggestedLabel: matched && bot.permissions.label ? (pr ? 'needs-review' : 'needs-triage') : null,
    matched,
    reasons,
    comment: action(bot.permissions.comment),
    label: action(bot.permissions.label),
    task: pr ? 'PR 审查' : 'Issue 分析',
    platformWrites: false as const,
  }
}
