import type { Binding, Endpoint, Model, Task } from '@merowl/contracts'
export type ModelList = { items: Model[]; endpoints: Endpoint[]; bindings: Binding[] }
export function choicesFor(data: ModelList, api: string, task: Task) {
  const repo = api.split('/repositories/')[1]?.split('/')[0]
  const find = (name: Task) => data.bindings.find((b) => b.repoId === repo && b.task === name)?.modelId
  const id = find(task) ?? find('default')
  return data.items.filter(
    (m) =>
      (!id || m.id === id) &&
      m.enabled &&
      m.credentialEnabled !== false &&
      data.endpoints.some((e) => e.url === m.endpoint),
  )
}
export const tasks: Record<Task, string> = {
  default: '仓库默认',
  ask: '代码与知识问答',
  analysis: '问题分析',
  extract: '单项提取',
  batch: '批量提取',
  issue: 'Issue 排查',
  issue_review: 'Issue 独立复核（本地零费率）',
  pr: 'PR（预留）',
}
