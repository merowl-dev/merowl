import { test, expect } from 'vitest'
import { fingerprint } from '@merowl/storage'
import { publishIssue } from './src/issue-publication'
const issue = { number: 2, state: 'open', title: '示例', body: '内容', updated_at: '2026-01-01T00:00:00Z' }
const stamp = {
  number: 2,
  updatedAt: issue.updated_at,
  digest: fingerprint({ ...issue, updatedAt: issue.updated_at }),
}
const grant = {
  appId: '1',
  installation: '2',
  grantId: '3',
  remote: { remoteId: '42', fullName: 'org/repo', mountKey: 'repo' },
}
const row = {
  ownerId: 'owner',
  reviewer: null,
  stamp,
  number: 2,
  kind: 'bug',
  priority: 'P2',
  labels: ['bug'],
  reply: '请补充版本信息',
  id: 'x',
  analysisId: 'a',
  snapshotId: 's',
  status: 'unknown',
  version: 3,
  updatedAt: '',
  bot: null,
  initialKind: 'bug',
}
test('远端变化时阻止写入，响应丢失不重发', async () => {
  const writes: string[] = []
  let changed = true
  const mock: typeof fetch = async (url, init) => {
    if (init?.method === 'POST') {
      writes.push(String(url))
      if (String(url).endsWith('/comments')) throw Error('timeout')
      return Response.json([])
    }
    if (String(url).endsWith('/2'))
      return Response.json({ ...issue, title: changed ? '另一版' : issue.title })
    return Response.json({ id: 42, full_name: 'org/repo', private: false })
  }
  await expect(publishIssue({ row, grant }, 'fixture', mock)).rejects.toThrow('STALE')
  expect(writes).toHaveLength(0)
  changed = false
  const steps: string[] = []
  await expect(publishIssue({ row, grant }, 'fixture', mock, (step) => steps.push(step))).rejects.toThrow(
    'timeout',
  )
  expect(steps).toEqual(['sending', 'partial'])
  expect(writes.map((url) => url.split('/').pop())).toEqual(['labels', 'comments'])
})
