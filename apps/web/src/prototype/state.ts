import { computed, reactive, ref } from 'vue'
import { pages, repos, samples, type Kind, type Page, type Row } from './model'
import { toast } from '../design/vue/overlay/toast'
let closeToast: (() => void) | undefined
export function notify(title: string) {
  closeToast?.()
  closeToast = toast({ title, duration: 2200 })
}
export const en = ref(false)
export const t = (s: string) => s.split('|')[en.value ? 1 : 0] ?? s
export const ui = reactive({
  page: 'home' as Page,
  from: 'home' as Page,
  current: 128,
  repo: repos[0]!,
  repos: [...repos],
  rows: samples.map((x) => ({ ...x })),
  model: 'Local',
  mode: 'observe',
  budget: 300,
  spent: 126.8,
  workspace: 'Merowl Dev',
  questions: true,
  active: true,
  notify: true,
  notes: [] as string[],
  sources: {} as Record<string, string>,
  pendingRule: true,
  rule: '',
  checked: false,
})
export const current = computed(() => ui.rows.find((x) => x.id === ui.current)!)
export const pending = computed(() => ui.rows.filter((x) => x.state === 'review'))
export function go(page: Page, id?: number) {
  if (id !== undefined) ui.current = id
  if (page === 'report' && ui.page !== 'report') ui.from = ui.page
  ui.page = page
  window.scrollTo(0, 0)
  document.title = 'Merowl · ' + t(pages[page][1])
}
export function start(title: string, kind: Kind, repo: string, model: string, cost: number, base?: Row) {
  const id = Math.max(...ui.rows.map((x) => x.id)) + 1
  const row: Row = {
    id,
    title,
    kind,
    repo,
    model,
    cost,
    state: 'running',
    time: '刚刚|Now',
    path: base?.path ?? '',
    sample: !base,
    version: base?.version ?? 'a82f139',
    detail:
      base?.detail ??
      '这是本地模拟结果。未读取源代码，暂时无法定位具体文件。请核对发生问题的版本、入口与复现步骤。|Local simulation. No source was read. Verify version, entry point and steps to reproduce.',
  }
  ui.rows.unshift(row)
  ui.spent = Number((ui.spent + cost).toFixed(2))
  go('report', id)
  window.setTimeout(() => {
    const target = ui.rows.find((x) => x.id === id)
    if (target?.state === 'running') {
      target.state = 'review'
      if (ui.notify) notify(t('模拟分析已完成|Simulation complete') + ' · #' + id)
    }
  }, 2200)
}
export function download(row: Row) {
  const md = [
    '# ' + t(row.title),
    row.repo + ' · ' + (row.version ?? 'a82f139'),
    '## ' + t('模拟报告|Simulated report'),
    t(row.detail),
    row.path,
    '## ' + t('验证步骤|Verification'),
    t('复核触发条件，补充边界用例。测试未运行。|Check triggers and edge cases. Tests not run.'),
    row.note ?? '',
  ].join('\n\n')
  const a = document.createElement('a')
  a.href = URL.createObjectURL(new Blob([md], { type: 'text/markdown;charset=utf-8' }))
  a.download = 'Merowl-' + row.id + '.md'
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 1000)
}
