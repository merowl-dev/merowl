import { expect, test, vi } from 'vitest'
import { processProbe } from './src/probe'

test('拒绝携带额外字段的探针', async () => {
  const save = vi.fn()
  await expect(processProbe({ id: crypto.randomUUID(), path: 'forbidden' }, save)).rejects.toThrow()
  expect(save).not.toHaveBeenCalled()
})

test('保存成功后返回同一任务标识，失败时交由队列处理', async () => {
  const id = crypto.randomUUID()
  const save = vi.fn().mockRejectedValueOnce(new Error('failed')).mockResolvedValueOnce(undefined)
  await expect(processProbe({ id }, save)).rejects.toThrow('failed')
  expect(await processProbe({ id }, save)).toEqual({ id })
  expect(save).toHaveBeenCalledWith(id)
})
