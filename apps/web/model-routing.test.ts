import { test, expect } from 'vitest'
import { choicesFor, type ModelList } from './src/model-routing'
const url = 'http://127.0.0.1:1234/v1'
const api = 'workspaces/w/repositories/r/snapshots/s'
function data(): ModelList {
  return {
    endpoints: [{ url, local: true }],
    items: ['a', 'b'].map((id) => ({
      id,
      credentialId: id,
      model: 'shared',
      endpoint: url,
      input: '1',
      output: '1',
      budget: '5',
      spent: '0',
      held: '0',
      enabled: true,
      hasKey: true,
    })),
    bindings: [
      { repoId: 'r', task: 'default', version: 1, modelId: 'a' },
      { repoId: 'r', task: 'analysis', version: 1, modelId: 'b' },
    ],
  }
}
test('任务专属优先，另一个仓库不套用相同绑定', () => {
  const d = data()
  expect(choicesFor(d, api, 'ask').map((m) => m.id)).toEqual(['a'])
  expect(choicesFor(d, api, 'analysis').map((m) => m.id)).toEqual(['b'])
  expect(choicesFor(d, api.replace('/r/', '/other/'), 'batch')).toHaveLength(2)
})
test('固定模型或凭证不可用时不自动换用同名模型', () => {
  const d = data()
  d.items = d.items.map((m) => ({ ...m, credentialEnabled: m.id !== 'b' }))
  expect(choicesFor(d, api, 'analysis')).toEqual([])
  d.items = d.items.filter((m) => m.id !== 'b')
  expect(choicesFor(d, api, 'analysis')).toEqual([])
  d.endpoints = []
  expect(choicesFor(d, api, 'ask')).toEqual([])
})
