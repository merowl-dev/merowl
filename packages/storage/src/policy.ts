import type { PoolClient } from 'pg'
import type { Snapshot } from './intelligence'
type Member = Pick<Snapshot, 'workspaceId' | 'userId'>
type Fail = new (status: number, code: string) => Error
type RepoMember = Member & { keys: string[] }
type Route = { repoId: string; task: string; modelId: string | null; version: number }
type Limit = { scope: string; target: string; amount: number | null; version: number }
export async function policyLock(c: PoolClient, space: string) {
  await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', ['ai:' + space])
}
export function purpose(phase: string | null, mode?: string, batch?: string) {
  return batch ? 'batch' : phase ? 'analysis' : mode === 'extract' ? 'extract' : 'ask'
}
export async function checkBinding(c: PoolClient, s: Snapshot, task: string, id: string, Fail: Fail) {
  const binding = (
    await c.query<{ model_id: string }>(
      "SELECT model_id FROM ai_routes WHERE workspace_id=$1 AND repo_id=$2 AND model_id IS NOT NULL AND task IN ($3,'default') ORDER BY (task=$3) DESC LIMIT 1",
      [s.workspaceId, s.repoId, task],
    )
  ).rows[0]
  if (binding && binding.model_id !== id) throw new Fail(409, 'BINDING_CHANGED')
}
const limits = `SELECT l.scope,l.target,l.amount,l.version,
 coalesce(sum(a.cost) FILTER(WHERE a.status='settled'),0) AS used,
 coalesce(sum(a.held) FILTER(WHERE a.status IN ('reserved','sending','unknown')),0) AS held
 FROM ai_limits l LEFT JOIN ai_attempts a ON a.workspace_id=l.workspace_id AND
 CASE l.scope WHEN 'workspace' THEN true WHEN 'repo' THEN a.repo_id::text=l.target WHEN 'project' THEN a.project_id::text=l.target WHEN 'task' THEN a.task=l.target WHEN 'credential' THEN a.credential_id::text=l.target ELSE false END
 WHERE l.workspace_id=$1 GROUP BY l.workspace_id,l.scope,l.target`
export async function recordHold(
  c: PoolClient,
  s: Snapshot,
  id: string,
  task: string,
  batch: boolean,
  Fail: Fail,
) {
  const rows = await c.query<{ project_id: string; credential_id: string | null }>(
    `UPDATE ai_attempts a SET task=$4,repo_id=q.repo_id,project_id=r.project_id,actor_id=q.actor_id,credential_id=m.credential_id,credential_version=q.credential_version
 FROM code_questions q JOIN repositories r ON r.workspace_id=q.workspace_id AND r.id=q.repo_id JOIN ai_models m ON m.workspace_id=q.workspace_id AND m.id=q.model_id
 WHERE a.id=q.id AND q.workspace_id=$1 AND q.repo_id=$2 AND ${batch ? 'q.batch_id' : 'q.id'}=$3 AND a.status='reserved'
 RETURNING a.project_id,a.credential_id`,
    [s.workspaceId, s.repoId, id, task],
  )
  await holdLimit(c, s.workspaceId, s.repoId, task, rows.rows[0], Fail)
}
async function holdLimit(
  c: PoolClient,
  workspaceId: string,
  repoId: string,
  task: string,
  row: { project_id: string; credential_id: string | null } | undefined,
  Fail: Fail,
) {
  if (!row) throw new Fail(409, 'ESTIMATE_STALE')
  const exceeded = await c.query(
    `SELECT 1 FROM (${limits}) x WHERE amount<used+held AND ((scope='workspace') OR (scope='repo' AND target=$2) OR (scope='task' AND target=$3) OR (scope='project' AND target=$4) OR (scope='credential' AND target=$5))`,
    [workspaceId, repoId, task, row.project_id, row.credential_id],
  )
  if (exceeded.rowCount) throw new Fail(429, 'BUDGET_EXHAUSTED')
}
// PR 审查等独立任务没有 code_questions，按 pull_reviews 回填归属后复用同一限额检查。
export async function recordAttemptHold(
  c: PoolClient,
  s: { workspaceId: string; repoId: string; userId: string },
  id: string,
  task: string,
  Fail: Fail,
) {
  const rows = await c.query<{ project_id: string; credential_id: string | null }>(
    `UPDATE ai_attempts a SET task=$4,repo_id=p.repo_id,project_id=r.project_id,actor_id=p.actor_id,credential_id=m.credential_id,credential_version=p.credential_version
 FROM pull_reviews p JOIN repositories r ON r.workspace_id=p.workspace_id AND r.id=p.repo_id JOIN ai_models m ON m.workspace_id=p.workspace_id AND m.id=p.model_id
 WHERE a.id=p.id AND p.workspace_id=$1 AND p.repo_id=$2 AND p.actor_id=$3 AND p.id=$5 AND a.status='reserved'
 RETURNING a.project_id,a.credential_id`,
    [s.workspaceId, s.repoId, s.userId, task, id],
  )
  await holdLimit(c, s.workspaceId, s.repoId, task, rows.rows[0], Fail)
}
type Deps = {
  tx: <T>(fn: (c: PoolClient) => Promise<T>) => Promise<T>
  guard: (c: PoolClient, s: Member) => Promise<void>
  log: (c: PoolClient, s: Member, op: string, id: string) => Promise<void>
  Fail: Fail
}
export function policy({ tx, guard, log, Fail }: Deps) {
  function write<T>(s: Member, fn: (c: PoolClient) => Promise<T>) {
    return tx(async (c) => {
      await guard(c, s)
      await policyLock(c, s.workspaceId)
      return fn(c)
    })
  }
  async function repo(c: PoolClient, s: RepoMember, id: string) {
    if (
      !(
        await c.query(
          "SELECT 1 FROM repositories WHERE workspace_id=$1 AND id=$2 AND mount_key=ANY($3::text[]) AND status='active'",
          [s.workspaceId, id, s.keys],
        )
      ).rowCount
    )
      throw new Fail(404, 'NOT_FOUND')
  }
  const routes =
    'SELECT repo_id AS "repoId",task,model_id AS "modelId",version FROM ai_routes WHERE workspace_id=$1'
  return {
    credentialSecret: (s: Member, id: string, endpoint: string) =>
      tx(async (c) => {
        await guard(c, s)
        const row = (
          await c.query<{ secret: string }>(
            'SELECT secret FROM ai_credentials WHERE workspace_id=$1 AND id=$2 AND endpoint=$3 AND enabled',
            [s.workspaceId, id, endpoint],
          )
        ).rows[0]
        if (!row) throw new Fail(409, 'CREDENTIAL_CHANGED')
        return row.secret
      }),
    bindings: (s: Member) =>
      tx(async (c) => {
        await guard(c, s)
        return (await c.query(routes, [s.workspaceId])).rows
      }),
    policy: (s: Member) =>
      tx(async (c) => {
        await guard(c, s)
        const args = [s.workspaceId]
        const credentials = (
          await c.query(
            'SELECT id,name,endpoint,enabled,version FROM ai_credentials WHERE workspace_id=$1 ORDER BY name',
            args,
          )
        ).rows
        const calls = (
          await c.query(
            `SELECT a.id,a.bot_id AS "botId",a.bot_version AS "botVersion",a.repo_id AS "repoId",a.credential_id AS "credentialId",a.credential_version AS "credentialVersion",m.model,m.endpoint,a.task,a.created_at AS "createdAt",a.status,a.failure,a.cost,a.held,a.reconciled,a.input_tokens AS input,a.output_tokens AS output,round(extract(epoch from (a.finished_at-a.sent_at))*1000)::bigint::float8 AS duration FROM ai_attempts a JOIN ai_models m ON m.workspace_id=a.workspace_id AND m.id=a.model_id WHERE a.workspace_id=$1 ORDER BY (a.status='unknown') DESC,a.created_at DESC LIMIT 100`,
            args,
          )
        ).rows
        const usage = (
          await c.query(
            `SELECT to_char(a.created_at AT TIME ZONE 'UTC','YYYY-MM-DD') AS day,m.endpoint AS provider,m.model,a.repo_id AS "repoId",a.task,count(*) FILTER(WHERE a.sent_at IS NOT NULL)::int AS calls,coalesce(sum(coalesce(a.input_tokens,0)::bigint+coalesce(a.output_tokens,0)),0) AS tokens,coalesce(sum(a.cost),0) AS cost,count(*) FILTER(WHERE a.status='unknown')::int AS pending
 FROM ai_attempts a JOIN ai_models m ON m.workspace_id=a.workspace_id AND m.id=a.model_id WHERE a.workspace_id=$1 AND a.created_at>=(date_trunc('day',now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')-interval '29 days' GROUP BY 1,2,3,4,5 ORDER BY 1 DESC`,
            args,
          )
        ).rows
        return {
          credentials,
          calls,
          usage,
          credentialSecret: (s: Member, id: string, endpoint: string) =>
            tx(async (c) => {
              await guard(c, s)
              const row = (
                await c.query<{ secret: string }>(
                  'SELECT secret FROM ai_credentials WHERE workspace_id=$1 AND id=$2 AND endpoint=$3 AND enabled',
                  [s.workspaceId, id, endpoint],
                )
              ).rows[0]
              if (!row) throw new Fail(409, 'CREDENTIAL_CHANGED')
              return row.secret
            }),
          bindings: (await c.query(routes, args)).rows,
          limits: (await c.query(limits, args)).rows,
        }
      }),
    addCredential: (s: Member, d: { id: string; name: string; endpoint: string; secret: string }) =>
      write(s, async (c) => {
        if (
          !(
            await c.query(
              'INSERT INTO ai_credentials(workspace_id,id,name,endpoint,secret) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING',
              [s.workspaceId, d.id, d.name, d.endpoint, d.secret],
            )
          ).rowCount
        )
          throw new Fail(409, 'CREDENTIAL_EXISTS')
        await log(c, s, 'ai.credential.add', d.id)
        return { id: d.id }
      }),
    changeCredential: (
      s: Member,
      id: string,
      version: number,
      update: { secret: string } | { enabled: boolean },
    ) =>
      write(s, async (c) => {
        const rotation = 'secret' in update
        if (
          !(
            await c.query(
              `UPDATE ai_credentials SET ${rotation ? 'secret' : 'enabled'}=$4,version=version+1 WHERE workspace_id=$1 AND id=$2 AND version=$3`,
              [s.workspaceId, id, version, rotation ? update.secret : update.enabled],
            )
          ).rowCount
        )
          throw new Fail(409, 'VERSION_MISMATCH')
        await log(c, s, rotation ? 'ai.credential.rotate' : 'ai.credential.switch', id)
      }),
    bind: (s: RepoMember, d: Route) =>
      write(s, async (c) => {
        await repo(c, s, d.repoId)
        if (
          d.modelId &&
          !(
            await c.query(
              'SELECT 1 FROM ai_models m LEFT JOIN ai_credentials k ON k.workspace_id=m.workspace_id AND k.id=m.credential_id WHERE m.workspace_id=$1 AND m.id=$2 AND m.enabled AND m.deleted_at IS NULL AND (m.credential_id IS NULL OR k.enabled)',
              [s.workspaceId, d.modelId],
            )
          ).rowCount
        )
          throw new Fail(409, 'MODEL_DISABLED')
        const args = [s.workspaceId, d.repoId, d.task, d.modelId]
        const change = d.version
          ? await c.query(
              'UPDATE ai_routes SET model_id=$4,version=version+1 WHERE workspace_id=$1 AND repo_id=$2 AND task=$3 AND version=$5',
              [...args, d.version],
            )
          : await c.query(
              'INSERT INTO ai_routes(workspace_id,repo_id,task,model_id) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING',
              args,
            )
        if (!change.rowCount) throw new Fail(409, 'VERSION_MISMATCH')
        await log(c, s, 'ai.route.' + d.task, d.repoId)
      }),

    cap: (s: RepoMember, d: Limit) =>
      write(s, async (c) => {
        if (d.scope === 'repo') await repo(c, s, d.target)
        if (d.scope === 'project' || d.scope === 'credential') {
          const table = d.scope === 'project' ? 'projects' : 'ai_credentials'
          if (
            !(
              await c.query(`SELECT 1 FROM ${table} WHERE workspace_id=$1 AND id=$2`, [
                s.workspaceId,
                d.target,
              ])
            ).rowCount
          )
            throw new Fail(404, 'NOT_FOUND')
        }
        const args = [s.workspaceId, d.scope, d.target, d.amount]
        const change = d.version
          ? await c.query(
              'UPDATE ai_limits SET amount=$4,version=version+1 WHERE workspace_id=$1 AND scope=$2 AND target=$3 AND version=$5',
              [...args, d.version],
            )
          : await c.query(
              'INSERT INTO ai_limits(workspace_id,scope,target,amount) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING',
              args,
            )
        if (!change.rowCount) throw new Fail(409, 'VERSION_MISMATCH')
        if (
          (
            await c.query(
              `SELECT 1 FROM (${limits}) x WHERE scope=$2 AND target=$3 AND amount<used+held`,
              args.slice(0, 3),
            )
          ).rowCount
        )
          throw new Fail(409, 'BUDGET_CHANGED')
        await log(c, s, 'ai.limit.' + d.scope, d.target)
      }),
    reconcile: (s: Member, id: string, cost: string) =>
      write(s, async (c) => {
        const a = (
          await c.query<{ model_id: string; held: string }>(
            "UPDATE ai_attempts SET status='settled',reconciled=true,cost=$3 WHERE workspace_id=$1 AND id=$2 AND status='unknown' RETURNING model_id,held",
            [s.workspaceId, id, cost],
          )
        ).rows[0]
        if (!a) throw new Fail(409, 'VERSION_MISMATCH')
        await c.query('UPDATE ai_models SET held=held-$3,spent=spent+$4 WHERE workspace_id=$1 AND id=$2', [
          s.workspaceId,
          a.model_id,
          a.held,
          cost,
        ])
        await c.query('UPDATE code_questions SET cost=$3 WHERE workspace_id=$1 AND id=$2', [
          s.workspaceId,
          id,
          cost,
        ])
        await c.query('UPDATE pull_reviews SET cost=$3 WHERE workspace_id=$1 AND id=$2', [
          s.workspaceId,
          id,
          cost,
        ])
        await log(c, s, 'ai.reconcile', id)
      }),
  }
}
