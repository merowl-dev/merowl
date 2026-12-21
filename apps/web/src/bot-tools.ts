import type { BotConfig, EventRules, Portable } from '@merowl/contracts'
export const triggers: Record<EventRules['events'][number], string> = {
  'issues.opened': 'Issue 新建',
  'issues.reopened': 'Issue 重开',
  'issues.labeled': 'Issue 添加标签',
  'issue_comment.created': 'Issue 新评论',
  'pull_request.opened': 'PR 新建',
  'pull_request.synchronize': 'PR 推送提交',
  'pull_request.ready_for_review': 'PR 转为可审查',
}
export function portable(b: BotConfig): Portable {
  const { avatar, role, duties, prompt, tone, rules } = b
  const { ask, analysis, knowledge } = b.permissions
  return {
    format: 'merowl.bot/1',
    config: {
      avatar,
      role,
      duties,
      prompt,
      tone,
      rules: { ...rules, autoIssue: false },
      ask,
      analysis,
      knowledge,
    },
  }
}
export function applyTemplate(source: Portable, blank: BotConfig): BotConfig {
  const { avatar, role, duties, prompt, tone, rules, ask, analysis, knowledge } = source.config
  return {
    ...blank,
    name: '',
    avatar,
    role,
    duties,
    prompt,
    tone,
    rules: { ...rules, autoIssue: false },
    enabled: false,
    mode: 'observe',
    repoIds: [],
    budget: 0,
    modelId: '',
    permissions: { ask, analysis, knowledge, remote: false, label: false, comment: false },
  }
}
export const splitTerms = (s: string) => [
  ...new Set(
    s
      .split(/[,，\n]/)
      .map((t) => t.trim())
      .filter(Boolean),
  ),
]
