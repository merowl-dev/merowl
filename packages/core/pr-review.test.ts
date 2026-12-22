import { test, expect } from 'vitest'
import {
  diffLines,
  fitPrEvidence,
  isTestPath,
  prMaxPromptBytes,
  prPrompt,
  prReport,
  prReviewSystem,
  pullLinks,
  type PrReportMeta,
  type PrReviewData,
} from './src/pr-review'

const patch = `@@ -1,4 +1,5 @@
 const a = 1
-const b = 2
+const b = 3
+const c = 4
 export function f() {}
@@ -10,2 +11,2 @@
-x
+y`

const files = [
  {
    path: 'src/auth.ts',
    status: 'modified',
    additions: 2,
    deletions: 1,
    changes: 3,
    patch,
    truncated: false,
  },
  {
    path: 'tests/auth.test.ts',
    status: 'modified',
    additions: 1,
    deletions: 0,
    changes: 1,
    patch: '@@ -1 +1,2 @@\n test()\n+',
    truncated: false,
  },
]
const baseMeta: PrReportMeta = {
  pull: {
    number: 7,
    title: 'fix auth',
    baseRef: 'main',
    headRef: 'fix',
    baseSha: 'a'.repeat(40),
    headSha: 'b'.repeat(40),
    mergeBaseSha: 'c'.repeat(40),
    state: 'open',
    merged: false,
  },
  snapshot: { id: 'snap-1', commit: 'd'.repeat(40) },
  issue: { number: 3, title: '登录失败', state: 'open', updatedAt: '2026-12-01T00:00:00.000Z' },
  links: [{ issueNumber: 3, relation: 'fixes', source: 'title' }],
  files,
  totalFiles: 2,
  filesTruncated: false,
}

test('显式关联只接受标题与正文中的 fixes/refs 引用', () => {
  expect(pullLinks('Fix #3 login', 'Closes #4; see #5 and #3, foo/#6', 7)).toEqual([
    { issueNumber: 3, relation: 'fixes', source: 'title' },
    { issueNumber: 4, relation: 'fixes', source: 'body' },
    { issueNumber: 5, relation: 'refs', source: 'body' },
  ])
  expect(pullLinks('#7 self', '#8 ref then fixes #8', 7)).toEqual([
    { issueNumber: 8, relation: 'fixes', source: 'body' },
  ])
  expect(pullLinks('no links', 'url https://example.test/issues/9', 7)).toEqual([])
})

test('识别常见测试路径', () => {
  expect(isTestPath('tests/auth.ts')).toBe(true)
  expect(isTestPath('src/__tests__/a.tsx')).toBe(true)
  expect(isTestPath('pkg/foo_test.go')).toBe(true)
  expect(isTestPath('A.java')).toBe(false)
  expect(isTestPath('ATest.java')).toBe(true)
  expect(isTestPath('src/auth.ts')).toBe(false)
})

test('按补丁新增行与上下文行建立行号映射', () => {
  const lines = diffLines(patch)
  expect(lines.get(2)).toEqual({ text: 'const b = 3', added: true })
  expect(lines.get(3)).toEqual({ text: 'const c = 4', added: true })
  expect(lines.get(4)).toEqual({ text: 'export function f() {}', added: false })
  expect(lines.get(1)).toEqual({ text: 'const a = 1', added: false })
  expect(lines.get(9)).toBeUndefined()
  expect(lines.get(11)).toEqual({ text: 'y', added: true })
})

test('证据预算内优先保留补丁与目标分支上下文', () => {
  const data: PrReviewData = {
    snapshot: { id: 'snap-1', commit: 'd'.repeat(40) },
    pull: {
      number: 7,
      title: 'fix auth',
      body: 'body',
      state: 'open',
      merged: false,
      draft: false,
      author: 'dev',
      baseRef: 'main',
      headRef: 'fix',
      baseSha: 'a'.repeat(40),
      headSha: 'b'.repeat(40),
      mergeBaseSha: 'c'.repeat(40),
    },
    issue: { number: 3, title: '登录失败', body: 'x'.repeat(2000), state: 'open', updatedAt: '2026-12-01T00:00:00.000Z' },
    links: [{ issueNumber: 3, relation: 'fixes', source: 'title' }],
    files: files.map((f) => ({ ...f, patch: f.patch + '\n' + 'x'.repeat(2000) })),
    totalFiles: 2,
    filesTruncated: false,
    baseFiles: [
      { path: 'src/auth.ts', kind: 'base', content: 'base content'.repeat(200) },
      { path: 'tests/auth.test.ts', kind: 'test', content: 'test content' },
      { path: 'src/main.ts', kind: 'caller', content: 'caller content' },
    ],
    focus: '关注鉴权',
  }
  const fitted = fitPrEvidence(data)
  const bytes = Buffer.byteLength(prPrompt(fitted.context, fitted.evidence)) + Buffer.byteLength(prReviewSystem())
  expect(bytes + 256).toBeLessThanOrEqual(prMaxPromptBytes)
  expect(fitted.evidence.length).toBeLessThanOrEqual(8)
  expect(fitted.evidence.some((e) => e.kind === 'diff' && e.path === 'src/auth.ts')).toBe(true)
  expect(fitted.evidence.some((e) => e.kind === 'base')).toBe(true)
  expect(fitted.evidence.some((e) => e.kind === 'test')).toBe(true)
  expect(fitted.evidence.some((e) => e.kind === 'caller')).toBe(true)
})

test('报告核对文件、行号与补丁证据', () => {
  const report = prReport(
    JSON.stringify({
      summary: '修复登录校验',
      impact: '影响登录入口',
      issueAlignment: '符合 #3',
      requirements: ['允许正确密码登录'],
      findings: [
        {
          path: 'src/auth.ts',
          line: 2,
          risk: 'high',
          title: '空密码仍可通过',
          detail: '条件缺少长度判断',
          suggestion: '增加空值校验',
        },
        { path: 'unknown.ts', line: 1, risk: 'low', title: 'x', detail: 'y' },
        { path: 'src/auth.ts', line: 9, risk: 'medium', title: '行号不对', detail: '说明' },
      ],
      testGaps: ['未覆盖空密码'],
      risks: ['可能导致旧客户端失败'],
      recommendation: 'approve',
      missing: [],
    }),
    baseMeta,
  )
  expect(report.source).toBe('model')
  expect(report.urgency).toBe('unknown')
  expect(report.testsExecuted).toBe('not_run')
  expect(report.testsChanged).toEqual(['tests/auth.test.ts'])
  expect(report.findings).toHaveLength(2)
  expect(report.findings[0]).toMatchObject({
    path: 'src/auth.ts',
    line: 2,
    risk: 'high',
    excerpt: 'const b = 3',
  })
  expect(report.findings[1]?.line).toBeNull()
  expect(report.recommendation).toBe('changes')
  expect(report.warnings.join('\n')).toContain('未知文件')
  expect(report.warnings.join('\n')).toContain('风险')
})

test('无关联 Issue 时不宣称需求核对，并清洗测试执行声明', () => {
  const report = prReport(
    JSON.stringify({
      summary: '重构模块；所有测试通过。',
      impact: '仅内部结构',
      issueAlignment: '不应保留',
      requirements: ['不应保留'],
      findings: [],
      testGaps: [],
      risks: [],
      recommendation: 'approve',
      missing: [],
    }),
    { ...baseMeta, issue: null, links: [], files: [files[0]!], totalFiles: 1 },
  )
  expect(report.issue).toBeNull()
  expect(report.issueAlignment).toBe('')
  expect(report.requirements).toEqual([])
  expect(report.summary).toBe('重构模块；')
  expect(report.warnings.join('\n')).toContain('测试执行声明')
  expect(report.warnings.join('\n')).toContain('未显式关联')
  expect(report.testsChanged).toEqual([])
})

test('证据截断时不能直接建议合入，非法输出回退为未知建议', () => {
  const truncated = prReport(
    JSON.stringify({ summary: 's', impact: 'i', findings: [], recommendation: 'approve' }),
    { ...baseMeta, filesTruncated: true, totalFiles: 30, files: [files[0]!] },
  )
  expect(truncated.recommendation).toBe('attention')
  expect(truncated.warnings.join('\n')).toContain('证据不完整')
  const fallback = prReport('not json', baseMeta)
  expect(fallback.source).toBe('fallback')
  expect(fallback.recommendation).toBe('unknown')
  expect(fallback.urgency).toBe('unknown')
  expect(fallback.testsExecuted).toBe('not_run')
  expect(fallback.findings).toEqual([])
  expect(fallback.warnings.join('\n')).toContain('不是有效 JSON')
})
