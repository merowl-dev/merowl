const { randomBytes, randomUUID } = require('node:crypto')
const { readFileSync } = require('node:fs')
const { join } = require('node:path')
const assert = require('node:assert/strict')
const { seal, unseal } = require('../../packages/ai/dist/index.js')

// 只在隔离测试库中运行。临时 schema 不可见生产表，整次升级在结束时回滚。
module.exports = async (client) => {
  const schema = 'upgrade_' + randomBytes(8).toString('hex')
  const run = (filename) =>
    client.query(readFileSync(join(__dirname, '../../packages/storage/migrations', filename), 'utf8'))
  const space = randomUUID(),
    id = randomUUID(),
    value = randomBytes(28).toString('hex')
  const encrypted = await seal(value, space + ':' + id)
  await client.query('BEGIN')
  try {
    await client.query('CREATE SCHEMA ' + schema)
    await client.query('SET LOCAL search_path TO ' + schema)
    for (const name of [
      '0000_identity',
      '0001_local_git',
      '0002_code_index',
      '0003_graph_ai',
      '0004_investigations',
      '0005_knowledge',
      '0006_lineage',
      '0007_knowledge_decisions',
      '0008_intake',
    ])
      await run(name + '.sql')
    await client.query("INSERT INTO workspaces(id,name) VALUES($1,'升级样本')", [space])
    await client.query(
      "INSERT INTO ai_models(workspace_id,id,endpoint,model,secret,input,output,budget) VALUES($1,$2,'http://127.0.0.1:11434/v1','test',$3,1,1,3)",
      [space, id, encrypted],
    )
    await run('0009_model_policy.sql')
    const row = (
      await client.query(
        'SELECT m.secret,m.credential_id,k.secret AS ciphertext FROM ai_models m JOIN ai_credentials k ON k.workspace_id=m.workspace_id AND k.id=m.credential_id AND k.endpoint=m.endpoint',
      )
    ).rows[0]
    assert.equal(row.secret, null)
    assert.equal(row.credential_id, id)
    assert.ok((await unseal(row.ciphertext, space + ':' + id)) === value)
    await assert.rejects(unseal(row.ciphertext, space + ':' + randomUUID()))
  } finally {
    await client.query('ROLLBACK')
  }
}
