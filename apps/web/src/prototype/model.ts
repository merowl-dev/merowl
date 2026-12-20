export const pages = {
  home: ['dashboard', '工作台|Overview'],
  repos: ['folder', '项目仓库|Repositories'],
  bots: ['bot', '机器人|Bots'],
  tasks: ['layers', '任务中心|Tasks'],
  issues: ['issue', '问题跟踪|Issues'],
  prs: ['pr', '合并请求|Pull requests'],
  knowledge: ['book', '知识中心|Knowledge'],
  models: ['cpu', '模型与用量|Models & usage'],
  lab: ['terminal', '调试实验室|Playground'],
  settings: ['sliders', '设置与诊断|Settings'],
  report: ['file', '分析报告|Analysis report'],
  setup: ['user', '初始化与登录|Setup & sign-in'],
} as const
export type Page = keyof typeof pages
export type Kind = 'Issue' | 'PR' | 'Scan'
export type State = 'review' | 'done' | 'running' | 'stopped' | 'failed'
export type Row = {
  id: number
  kind: Kind
  title: string
  repo: string
  state: State
  time: string
  path: string
  detail: string
  sample?: boolean
  model?: string
  cost?: number
  feedback?: string
  note?: string
  risk?: boolean
  version?: string
}
export const names: Record<State, string> = {
  review: '待确认|Review',
  done: '已完成|Complete',
  running: '分析中|Running',
  stopped: '已取消|Cancelled',
  failed: '失败|Failed',
}
export const kinds: Record<Kind, string> = {
  Issue: 'Issue 定位|Issue triage',
  PR: 'PR 审查|PR review',
  Scan: '知识索引|Indexing',
}
export const repos = ['merowl-dev/shop-core', 'merowl-dev/auth-service', 'merowl-dev/ai-commit']
export const samples: Row[] = [
  {
    id: 128,
    kind: 'Issue',
    title: '订单取消后库存未正确恢复|Stock not restored on order cancellation',
    repo: repos[0]!,
    state: 'review',
    time: '2 分钟前|2 min ago',
    path: 'src/orders/cancel.ts',
    detail:
      '超时分支只更新了订单状态。异步补偿可能已经处理库存，需先核对订阅范围。|The timeout path updates order status. Check the compensation subscriber before releasing stock.',
    risk: true,
  },
  {
    id: 256,
    kind: 'PR',
    title: '重构 OAuth 回调与令牌刷新逻辑|Refactor OAuth callback and token refresh',
    repo: repos[1]!,
    state: 'done',
    time: '12 分钟前|12 min ago',
    path: 'src/auth/refresh.ts',
    detail:
      '新增刷新前的过期判断。两个并发请求仍可能同时发起刷新，建议增加并发回归测试。|An expiry guard was added. Test simultaneous refresh requests.',
  },
  {
    id: 94,
    kind: 'Issue',
    title: '模型请求超时后按钮一直加载|Button stays busy after model timeout',
    repo: repos[2]!,
    state: 'review',
    time: '26 分钟前|26 min ago',
    path: 'src/GenerateAction.kt',
    detail:
      '超时异常提前返回，未执行按钮状态恢复。建议验证 finally 分支。|Timeout returns before resetting the button. Check the finally block.',
  },
  {
    id: 253,
    kind: 'PR',
    title: '为分析任务增加幂等校验|Deduplicate analysis jobs',
    repo: repos[0]!,
    state: 'done',
    time: '43 分钟前|43 min ago',
    path: 'src/jobs/submit.ts',
    detail:
      '任务增加请求键，建议补充相同键不同输入的冲突测试。|Request keys were added. Test conflicting input with the same key.',
  },
  {
    id: 82,
    kind: 'Scan',
    title: '刷新主分支模块索引|Refresh module index',
    repo: repos[1]!,
    state: 'done',
    time: '1 小时前|1 hr ago',
    path: 'docs/modules.md',
    detail: '已扫描 46 个模块，发现 2 条待复核规则。|Scanned 46 modules. Two rules need review.',
  },
  {
    id: 251,
    kind: 'PR',
    title: '统一应用配置加载方式|Unify configuration loading',
    repo: repos[0]!,
    state: 'review',
    time: '2 小时前|2 hr ago',
    path: 'src/config.ts',
    detail:
      '新增环境变量回退。需核对默认值是否改变旧版行为。|Check whether environment defaults change previous behavior.',
    risk: true,
  },
  {
    id: 90,
    kind: 'Issue',
    title: '导出任务时报告丢失引用|Missing references in task export',
    repo: repos[2]!,
    state: 'failed',
    time: '3 小时前|3 hr ago',
    path: 'src/Export.kt',
    detail: '模拟上游服务连接失败，未获得响应。|Simulated service unavailable.',
  },
]
export function matches(rows: Row[], query: string) {
  const term = query.trim().toLowerCase()
  return rows.filter((row) =>
    [row.title, row.repo, row.kind, '#' + row.id].join(' ').toLowerCase().includes(term),
  )
}
export function quote(text: string, model: string, deep: boolean) {
  const tokens = (1200 + Array.from(text).length * 2) * (deep ? 3 : 1)
  const cost = model === 'Local' ? 0 : Math.ceil(tokens * (model === 'Pro' ? 0.021 : 0.008)) / 100
  return { tokens, cost }
}
export const evidence: Record<number, string> = {
  128: "if (reason === 'timeout') {\n  return markCancelled(order)\n}\nawait inventory.release(order.items)\nreturn markCancelled(order)",
  256: '- return refresh(token)\n+ if (!isExpired(token)) return token\n+ return refresh(token)',
  94: 'catch (e: TimeoutException) {\n    return\n}\nbutton.isLoading = false',
  253: '- await queue.add(task)\n+ await submitOnce(requestKey, task)',
  251: '- const mode = config.mode\n+ const mode = env.MODE ?? config.mode',
  82: 'auth → session → refresh\napi → router → middleware',
}
