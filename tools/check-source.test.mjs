import test from 'node:test'
import assert from 'node:assert/strict'
import { inspect } from './check-source.mjs'
test('排除嵌套运行数据、密钥和本地归档，保留示例文件与迁移', () => {
  for (const name of [
    'apps/api/.env.local',
    'docs/id_rsa',
    'keys/test.pem',
    'work/dump.rdb',
    'site/login.txt',
    '.local/test.cjs',
    'data.sqlite',
    'demo.zip',
  ])
    assert.ok(inspect(name, Buffer.alloc(0)).length)
  for (const name of ['.env.example', 'deploy/001-probe.sql', '.github/workflows/check.yml'])
    assert.deepEqual(inspect(name, Buffer.from('example')), [])
})
test('发现疑似凭证时只返回分类及行号', () => {
  const value = 'github_pat_' + 'a'.repeat(50)
  const messages = inspect('example.txt', Buffer.from('Title\n' + value))
  assert.match(messages[0], /第 2 行/)
  assert.ok(!messages[0].includes(value))
  assert.ok(inspect('foo.ts', Buffer.from('https://sample:' + 'dummy' + '@example.org')).length)
  assert.deepEqual(inspect('test.ts', Buffer.from('const key = randomUUID()')), [])
})
test('HTML 自动填充提示不会掩盖真正的密码赋值', () => {
  const hint = Buffer.from("ok ? 'new-password' : 'current-password'")
  assert.deepEqual(inspect('account.vue', hint), [])
  const literal = Buffer.from('password = ' + JSON.stringify('A'.repeat(20)))
  assert.ok(inspect('example.mjs', literal).length)
})
