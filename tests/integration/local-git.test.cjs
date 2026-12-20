const { test } = require('node:test')
const assert = require('node:assert/strict')
const { mkdtempSync, rmSync, readFileSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { scanLocal } = require('../../apps/worker/dist/local-git.js')
const fixture = require('./local-fixture.cjs')

test('固定提交树：工作区、链接、敏感文件与构建产物均不入库', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'merowl-fixture-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const commit = fixture(root)
  const result = await scanLocal(root, 'merowl-demo', 'HEAD')
  assert.equal(result.commit, commit, result.failure)
  assert.deepEqual(
    result.files.map((f) => f.path),
    ['README.md', 'src/main.ts'],
  )
  assert.deepEqual(await scanLocal(root, 'merowl-demo', commit), result)
  assert.equal((await scanLocal(root, 'merowl-demo', 'missing')).failure, 'INVALID_REF')
  assert.equal((await scanLocal(root, '../other', 'HEAD')).failure, 'SOURCE_DENIED')
  assert.equal(readFileSync(join(root, 'merowl-demo', 'README.md'), 'utf8'), 'uncommitted')
})
