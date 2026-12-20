import { recordHold } from './policy'
import type { PoolClient } from 'pg'
import type { AIModel, Snapshot, Proof } from './intelligence'
type Input = { id: string; line: number; material: boolean }
type Review = { accept: boolean; items: { id: string; index: number; body: string; kind: string }[] }
type Control = { version: number; action: 'start' | 'pause' | 'resume' | 'cancel' }
type Price = (
  m: AIModel,
  source: Omit<Proof, 'id' | 'digest'>,
) => { estimate: number; ceiling: number; reserved: string; proof: Proof }
type Dependencies = {
  tx: <T>(fn: (c: PoolClient) => Promise<T>) => Promise<T>
  scope: (c: PoolClient, s: Snapshot) => Promise<string>
  model: (c: PoolClient, s: Snapshot, id: string, task: string, expected?: number) => Promise<AIModel>
  log: (c: PoolClient, s: Snapshot, op: string, id: string) => Promise<void>
  lock: (c: PoolClient, s: Snapshot) => Promise<void>
  Fail: new (status: number, code: string) => Error
}
const where = 'workspace_id=$1 AND repo_id=$2 AND snapshot_id=$3'
const owned = where + ' AND actor_id=$4'
const keys = (s: Snapshot) => [s.workspaceId, s.repoId, s.snapshotId]
const actor = (s: Snapshot) => [...keys(s), s.userId]
const header = `SELECT b.id,b.status,b.version,b.created_at AS "createdAt",b.expires,m.model,m.endpoint,
 (SELECT count(*)::int FROM code_questions WHERE batch_id=b.id) AS count,
 (SELECT sum(reserved) FROM code_questions WHERE batch_id=b.id) AS total FROM knowledge_batches b JOIN ai_models m ON (m.workspace_id,m.id)=(b.workspace_id,b.model_id)
 WHERE b.workspace_id=$1 AND b.repo_id=$2 AND b.snapshot_id=$3 AND b.actor_id=$4`
export function intake({ tx, scope, model, log, lock, Fail }: Dependencies) {
  async function access<T>(s: Snapshot, f: (c: PoolClient) => Promise<T>) {
    return tx(async (c) => {
      await scope(c, s)
      return f(c)
    })
  }
  async function detail(c: PoolClient, s: Snapshot, id: string) {
    const args = [...actor(s), id]
    const batch = (await c.query(header + ' AND b.id=$5', args)).rows[0]
    if (!batch) throw new Fail(404, 'NOT_FOUND')
    const { rows } = await c.query(
      `SELECT id,status,question,evidence,model_id AS "modelId",estimate,ceiling,reserved,expires,answer,citations,input_tokens AS "inputTokens",output_tokens AS "outputTokens",cost,failure,result,context->>'materialId' AS "materialId",draft_reviews AS reviews FROM code_questions WHERE ${owned} AND batch_id=$5 ORDER BY position_in_batch`,
      args,
    )
    return { ...batch, rows }
  }
  return {
    materials: (s: Snapshot) =>
      access(
        s,
        async (c) =>
          (
            await c.query(
              `SELECT id,name,digest,length(content) AS size,created_at AS "createdAt" FROM knowledge_materials WHERE ${where} ORDER BY created_at DESC`,
              keys(s),
            )
          ).rows,
      ),
    material: (s: Snapshot, id: string) =>
      access(s, async (c) => {
        const row = (
          await c.query<{ id: string; name: string; content: string; digest: string }>(
            `SELECT id,name,content,digest FROM knowledge_materials WHERE ${where} AND id=$4`,
            [...keys(s), id],
          )
        ).rows[0]
        if (!row) throw new Fail(404, 'NOT_FOUND')
        return row
      }),
    addMaterial: (s: Snapshot, data: { name: string; content: string }, digest: string) =>
      access(s, async (c) => {
        const row = (
          await c.query<{ id: string }>(
            'INSERT INTO knowledge_materials(workspace_id,repo_id,snapshot_id,actor_id,name,content,digest) VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING RETURNING id',
            [...actor(s), data.name, data.content, digest],
          )
        ).rows[0]
        if (!row) throw new Fail(409, 'VERSION_MISMATCH')
        await log(c, s, 'knowledge.import', row.id)
        return row
      }),
    batches: (s: Snapshot) =>
      access(s, async (c) => (await c.query(header + ' ORDER BY b.created_at DESC LIMIT 40', actor(s))).rows),
    batch: (s: Snapshot, id: string) => access(s, (c) => detail(c, s, id)),
    plan: (s: Snapshot, data: { modelId: string; items: Input[] }, price: Price) =>
      access(s, async (c) => {
        const m = await model(c, s, data.modelId, 'batch')
        const batch = (
          await c.query<{ id: string }>(
            'INSERT INTO knowledge_batches(workspace_id,repo_id,snapshot_id,actor_id,model_id) VALUES($1,$2,$3,$4,$5) RETURNING id',
            [...actor(s), m.id],
          )
        ).rows[0]
        if (!batch) throw new Fail(409, 'VERSION_MISMATCH')
        for (const [i, item] of data.items.entries()) {
          const material = `SELECT '资料/'||name AS path,digest AS oid,content FROM knowledge_materials WHERE ${where} AND id=$4`
          const file = `SELECT f.path,f.blob_oid AS oid,a.content FROM snapshot_files f JOIN code_artifacts a ON (a.workspace_id,a.repo_id,a.id)=(f.workspace_id,f.repo_id,f.artifact_id) WHERE f.workspace_id=$1 AND f.repo_id=$2 AND f.snapshot_id=$3 AND f.file_id=$4`
          const row = (
            await c.query<{ path: string; oid: string; excerpt: string }>(
              `SELECT path,oid,array_to_string((string_to_array(regexp_replace(content,chr(10)||'$',''),chr(10)))[$5:$5+19],chr(10)) AS excerpt FROM (${item.material ? material : file}) src`,
              [...keys(s), item.id, item.line],
            )
          ).rows[0]
          if (!row?.excerpt?.trim()) throw new Fail(422, 'NO_EVIDENCE')
          const lines = row.excerpt.split('\n')
          while (lines.length && Buffer.byteLength(lines.join('\n')) > 2600) lines.pop()
          const excerpt = lines.join('\n')
          if (!excerpt.trim()) throw new Fail(422, 'NO_EVIDENCE')
          const quote = price(m, {
            path: row.path,
            oid: row.oid,
            excerpt,
            line: item.line,
            endLine: item.line + lines.length - 1,
            fileId: item.id,
          })
          const context = {
            mode: 'extract',
            model: m.model,
            endpoint: m.endpoint,
            automatic: false,
            limit: quote.reserved,
            materialId: item.material ? item.id : null,
          }
          await c.query(
            `INSERT INTO code_questions(workspace_id,repo_id,snapshot_id,actor_id,model_id,batch_id,position_in_batch,question,evidence,estimate,ceiling,reserved,context,credential_version)
 SELECT workspace_id,repo_id,snapshot_id,actor_id,model_id,id,$2,$3,$4,$5,$6,$7,$8,$9 FROM knowledge_batches WHERE id=$1`,
            [
              batch.id,
              i,
              question,
              JSON.stringify([quote.proof]),
              quote.estimate,
              quote.ceiling,
              quote.reserved,
              JSON.stringify(context),
              m.credentialVersion,
            ],
          )
        }
        return detail(c, s, batch.id)
      }),
    control: (s: Snapshot, id: string, data: Control, allowed: (url: string) => boolean) =>
      access(s, async (c) => {
        const args = [...actor(s), id]
        const b = (
          await c.query(
            `SELECT *,expires>now() AS valid FROM knowledge_batches WHERE ${owned} AND id=$5 FOR UPDATE`,
            args,
          )
        ).rows[0]
        if (!b) throw new Fail(404, 'NOT_FOUND')
        const action = data.action
        if (
          data.version !== b.version ||
          b.status === 'cancelled' ||
          (action !== 'cancel' &&
            (!b.valid || b.status !== { start: 'preview', pause: 'running', resume: 'paused' }[action]))
        )
          throw new Fail(409, 'ESTIMATE_STALE')
        if (action === 'start' || action === 'resume') {
          const ver = (
            await c.query<{ credential_version: number }>(
              'SELECT credential_version FROM code_questions WHERE batch_id=$1 LIMIT 1',
              [id],
            )
          ).rows[0]
          if (!ver) throw new Fail(409, 'ESTIMATE_STALE')
          const m = await model(c, s, b.model_id, 'batch', ver.credential_version)
          if (!allowed(m.endpoint)) throw new Fail(403, 'POLICY_DENIED')
          if (action === 'start') {
            const hold = await c.query(
              `WITH fee AS (SELECT sum(reserved) AS total FROM code_questions WHERE batch_id=$3 AND status='preview') UPDATE ai_models SET held=held+fee.total FROM fee WHERE workspace_id=$1 AND id=$2 AND spent+held+fee.total<=budget`,
              [s.workspaceId, m.id, id],
            )
            if (!hold.rowCount) throw new Fail(429, 'BUDGET_EXHAUSTED')
            await c.query(
              `INSERT INTO ai_attempts(id,workspace_id,model_id,held,status) SELECT id,workspace_id,model_id,reserved,'reserved' FROM code_questions WHERE batch_id=$1 AND status='preview'`,
              [id],
            )
            await recordHold(c, s, id, 'batch', true, Fail)
            await c.query(
              `UPDATE code_questions SET status='queued',expires=now()+interval '24 hours' WHERE batch_id=$1 AND status='preview'`,
              [id],
            )
          }
        }
        if (action === 'cancel') {
          await c.query(
            `WITH released AS (UPDATE ai_attempts a SET status='released',cost=0,finished_at=now(),failure='CANCELLED' FROM code_questions q WHERE q.batch_id=$1 AND a.id=q.id AND a.status='reserved' RETURNING a.held)
 UPDATE ai_models SET held=held-coalesce((SELECT sum(held) FROM released),0) WHERE workspace_id=$2 AND id=$3`,
            [id, s.workspaceId, b.model_id],
          )
          await c.query(
            "UPDATE code_questions SET status='failed',failure='CANCELLED',cost=0 WHERE batch_id=$1 AND status IN ('queued','preview')",
            [id],
          )
        }
        await c.query(
          `UPDATE knowledge_batches SET status=$2,version=version+1,expires=CASE WHEN status='preview' AND $2='running' THEN now()+interval '24 hours' ELSE expires END WHERE id=$1`,
          [id, action === 'cancel' ? 'cancelled' : action === 'pause' ? 'paused' : 'running'],
        )
        await log(c, s, 'batch.' + action, id)
        return detail(c, s, id)
      }),
    reviewBatch: (s: Snapshot, id: string, data: Review) =>
      access(s, async (c) => {
        await lock(c, s)
        for (const item of data.items) {
          const row = (
            await c.query<{ source: Proof; material: string | null; ref: string }>(
              `SELECT evidence->0 AS source,context->>'materialId' AS material,result->'drafts'->$7::int->>'source' AS ref FROM code_questions WHERE ${owned} AND batch_id=$5 AND id=$6 AND status='done' AND NOT (draft_reviews ? $7::int::text) FOR UPDATE`,
              [...actor(s), id, item.id, item.index],
            )
          ).rows[0]
          if (!row || row.ref !== row.source.id) throw new Fail(409, 'VERSION_MISMATCH')
          let entryId: string | null = null
          if (data.accept) {
            const stored = (
              await c.query<{ id: string }>(
                `INSERT INTO project_knowledge(workspace_id,repo_id,snapshot_id,editor,kind,body,file_id,path,line,material_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT DO NOTHING RETURNING id`,
                [
                  ...actor(s),
                  item.kind,
                  item.body,
                  row.material ? null : row.source.fileId,
                  row.source.path,
                  row.source.line,
                  row.material,
                ],
              )
            ).rows[0]
            if (!stored) throw new Fail(409, 'VERSION_MISMATCH')
            entryId = stored.id
          }
          await c.query(
            `UPDATE code_questions SET draft_reviews=draft_reviews||jsonb_build_object($2::text,$3::jsonb) WHERE id=$1`,
            [item.id, String(item.index), JSON.stringify({ accepted: data.accept, entryId })],
          )
        }
        await log(c, s, data.accept ? 'batch.accept' : 'batch.reject', id)
        return detail(c, s, id)
      }),
  }
}
export const question = '提取选段中有依据的模块职责、业务规则、架构约束和编码规范。'
export const eligible = `(q.batch_id IS NULL OR EXISTS(SELECT 1 FROM knowledge_batches b WHERE b.id=q.batch_id AND b.status='running' AND b.expires>now() AND NOT EXISTS(SELECT 1 FROM code_questions p WHERE p.batch_id=b.id AND p.position_in_batch<q.position_in_batch AND (p.status<>'done' OR p.cost IS NULL))))`
