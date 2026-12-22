import { codeStore, publishIndex, type IndexData } from './code-store'
import type { Pool, PoolClient } from 'pg'
import { inheritKnowledge } from './inherit'
import { randomUUID } from 'node:crypto'

type RepositoryRow = {
  id: string
  projectId: string
  mountKey: string
  ref: string
  status: 'pending' | 'failed' | 'active'
  generation: number
  jobStatus: 'queued' | 'running' | 'failed' | 'succeeded'
  taskId: string
  failure: string | null
  commit: string | null
  count: number
}
type Scope = { workspaceId: string; userId: string }
type Input = {
  github?: { fullName: string; remoteId: string; mountKey: string }
  projectId: string
  mountKey: string
  ref: string
}
type Claim = {
  grantId: string | null
  github: { fullName: string; remoteId: string; mountKey: string } | null
  workspaceId: string
  repoId: string
  mountKey: string
  ref: string
  generation: number
  source: boolean
  pinned: string | null
  lease: string
}
type Result =
  | { index?: IndexData; commit: string; files: { path: string; oid: string }[] }
  | { failure: string }
export class RepositoryError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code)
  }
}

export function repositoryStore(pool: Pool) {
  async function tx<T>(work: (client: PoolClient) => Promise<T>) {
    const client = await pool.connect()
    try {
      await client.query('BEGIN')
      const result = await work(client)
      await client.query('COMMIT')
      return result
    } catch (e) {
      await client.query('ROLLBACK')
      throw e
    } finally {
      client.release()
    }
  }
  async function check(c: PoolClient, s: Scope) {
    const member = await c.query(
      'SELECT role FROM members WHERE workspace_id=$1 AND user_id=$2 AND revoked_at IS NULL FOR SHARE',
      [s.workspaceId, s.userId],
    )
    if (!member.rowCount) throw new RepositoryError(404, 'NOT_FOUND')
    if (!['admin', 'owner'].includes(member.rows[0].role)) throw new RepositoryError(403, 'FORBIDDEN')
  }
  async function audit(c: PoolClient, s: Scope, op: string, id: string, outcome = 'success') {
    await c.query(
      'INSERT INTO audit_events(workspace_id,actor_id,operation,target_ref,outcome) VALUES($1,$2,$3,$4,$5)',
      [s.workspaceId, s.userId, op, id, outcome],
    )
  }
  return {
    code: codeStore(pool, RepositoryError),
    async list(s: Scope, keys: string[]) {
      const projects = await pool.query<{ id: string; name: string }>(
        'select id,name from projects where workspace_id=$1 order by name,id',
        [s.workspaceId],
      )
      const repos = await pool.query<RepositoryRow>(
        `SELECT r.github,r.id,r.project_id AS "projectId",r.mount_key AS "mountKey",r.ref,r.status,r.generation,j.status AS "jobStatus",j.id AS "taskId",j.failure_code AS failure,ss.commit_oid AS commit,
      (select count(*)::integer from snapshot_files f where f.workspace_id=r.workspace_id and f.repo_id=r.id and f.snapshot_id=ss.id) AS count
      FROM repositories r JOIN LATERAL (select * from repository_jobs jj where jj.workspace_id=r.workspace_id AND jj.repo_id=r.id order by created_at desc,id limit 1) j ON true
      LEFT JOIN snapshots ss ON ss.workspace_id=r.workspace_id AND ss.repo_id=r.id AND ss.id=r.current_snapshot_id
      WHERE r.workspace_id=$1 AND r.status<>'revoked' AND r.mount_key=ANY($2::text[]) ORDER BY r.created_at DESC`,
        [s.workspaceId, keys],
      )
      return { projects: projects.rows, items: repos.rows }
    },
    async task(s: Scope, repoId: string, taskId: string, keys: string[]) {
      const {
        rows: [task],
      } = await pool.query(
        `SELECT j.id AS "taskId",j.status,CASE WHEN j.requested_ref IS NULL THEN 'connect' ELSE 'index' END AS stage,
      j.failure_code AS failure,NULL AS "reportId" FROM repository_jobs j
      JOIN repositories r ON r.workspace_id=j.workspace_id AND r.id=j.repo_id AND r.generation=j.generation
      WHERE j.workspace_id=$1 AND j.repo_id=$2 AND j.id=$3 AND r.status<>'revoked' AND r.mount_key=ANY($4::text[])`,
        [s.workspaceId, repoId, taskId, keys],
      )
      if (!task) throw new RepositoryError(404, 'NOT_FOUND')
      return task
    },
    async project(s: Scope, name: string) {
      return tx(async (c) => {
        await check(c, s)
        const { rows } = await c.query<{ id: string; name: string }>(
          'insert into projects(workspace_id,name) values($1,$2) returning id,name',
          [s.workspaceId, name],
        )
        if (!rows[0]) throw Error('未返回新项目')
        await audit(c, s, 'project.create', rows[0].id)
        return rows[0]
      })
    },
    async connect(s: Scope, input: Input, key: string) {
      return tx(async (c) => {
        // 同一空间的接入请求串行检查请求键和挂载占用，事务中不读磁盘。
        const w = s.workspaceId
        await check(c, s)
        await c.query('SELECT id FROM workspaces WHERE id=$1 FOR UPDATE', [w])
        const {
          rows: [prior],
        } = await c.query<{
          id: string
          repo: string
          status: string
          mount_key: string
          ref: string
          project_id: string
          requested_ref: string | null
        }>(
          `SELECT j.id,r.id AS repo,r.status,r.mount_key,r.ref,r.project_id,j.requested_ref FROM repository_jobs j
       JOIN repositories r ON r.workspace_id=j.workspace_id AND r.id=j.repo_id
       WHERE j.workspace_id=$1 AND actor_id=$2 AND request_key=$3`,
          [w, s.userId, key],
        )
        if (prior) {
          if (prior.status === 'revoked') throw new RepositoryError(404, 'NOT_FOUND')
          if (
            prior.requested_ref !== null ||
            prior.mount_key !== input.mountKey ||
            prior.ref !== input.ref ||
            prior.project_id !== input.projectId
          )
            throw new RepositoryError(409, 'IDEMPOTENCY_CONFLICT')
          return { repoId: prior.repo, taskId: prior.id }
        }
        if (
          !(await c.query('SELECT 1 FROM projects WHERE workspace_id=$1 AND id=$2', [w, input.projectId]))
            .rowCount
        )
          throw new RepositoryError(404, 'NOT_FOUND')
        const id = randomUUID(),
          taskId = randomUUID()
        const created = await c.query(
          `INSERT INTO repositories(workspace_id,id,project_id,mount_key,ref,status,github) VALUES($1,$2,$3,$4,$5,'pending',$6) ON CONFLICT DO NOTHING`,
          [
            w,
            id,
            input.projectId,
            input.mountKey,
            input.ref,
            input.github ? JSON.stringify(input.github) : null,
          ],
        )
        if (!created.rowCount) throw new RepositoryError(409, 'MOUNT_IN_USE')
        await c.query(
          'INSERT INTO repository_jobs(id,workspace_id,repo_id,actor_id,request_key,generation) VALUES($1,$2,$3,$4,$5,1)',
          [taskId, w, id, s.userId, key],
        )
        await audit(c, s, 'repository.connect', id)
        return { repoId: id, taskId }
      })
    },
    async unlink(s: Scope, repoId: string, generation: number) {
      await tx(async (c) => {
        await check(c, s)
        const values = [s.workspaceId, repoId]
        const {
          rows: [r],
        } = await c.query(
          "SELECT generation FROM repositories WHERE workspace_id=$1 AND id=$2 AND status<>'revoked' FOR UPDATE",
          values,
        )
        if (!r) throw new RepositoryError(404, 'NOT_FOUND')
        if (r.generation !== generation) throw new RepositoryError(412, 'VERSION_MISMATCH')
        await c.query(
          "UPDATE repositories SET generation=generation+1,status='revoked',current_snapshot_id=null WHERE workspace_id=$1 AND id=$2",
          values,
        )
        await c.query(
          "UPDATE repository_jobs SET status='cancelled',lease_id=null,lease_until=null WHERE workspace_id=$1 AND repo_id=$2 AND status IN ('queued','running')",
          values,
        )
        await c.query('DELETE FROM issue_auto WHERE workspace_id=$1 AND repo_id=$2', values)
        await c.query('DELETE FROM github_work WHERE workspace_id=$1 AND repo_id=$2', values)
        await c.query('DELETE FROM pull_reviews WHERE workspace_id=$1 AND repo_id=$2', values)
        await c.query('DELETE FROM github_pulls WHERE workspace_id=$1 AND repo_id=$2', values)
        await c.query('DELETE FROM github_issues WHERE workspace_id=$1 AND repo_id=$2', values)
        await c.query('DELETE FROM github_grants WHERE workspace_id=$1 AND repo_id=$2', values)
        await c.query('DELETE FROM github_challenges WHERE workspace_id=$1 AND repo_id=$2', values)
        await c.query('DELETE FROM snapshots WHERE workspace_id=$1 AND repo_id=$2', values)
        await c.query('DELETE FROM code_artifacts WHERE workspace_id=$1 AND repo_id=$2', values)
        await audit(c, s, 'repository.revoke', repoId)
      })
    },
    async dispatch() {
      const { rows } = await pool.query<{ id: string }>(`WITH due AS (SELECT id FROM repository_jobs
      WHERE (status='queued' AND ready_at<=now()) OR (status='running' AND lease_until<=now())
      ORDER BY ready_at LIMIT 10 FOR UPDATE SKIP LOCKED)
      UPDATE repository_jobs j SET status='queued',lease_id=null,lease_until=null,ready_at=now()+interval '30 seconds'
      FROM due WHERE due.id=j.id RETURNING j.id`)
      return rows
    },
    async claim(id: string) {
      const { rows } = await pool.query<Claim>(
        `UPDATE repository_jobs j SET status='running',lease_id=$2,lease_until=now()+interval '90 seconds',attempts=attempts+1
      FROM repositories r WHERE j.id=$1 AND j.status='queued' AND r.workspace_id=j.workspace_id AND r.id=j.repo_id AND r.generation=j.generation AND (r.status='pending' OR (r.status='active' AND j.requested_ref IS NOT NULL))
      RETURNING j.grant_id AS "grantId",r.github,r.workspace_id AS "workspaceId",r.id AS "repoId",r.mount_key AS "mountKey",coalesce(j.requested_ref,r.ref) AS ref,r.generation,j.lease_id AS lease,j.requested_ref IS NOT NULL AS source,j.pinned_commit AS pinned`,
        [id, randomUUID()],
      )
      return rows[0]
    },
    async grant(job: Claim) {
      return (
        await pool.query<{ appId: string; installation: string; grantId: string }>(
          `SELECT g.app_id AS "appId",g.installation,g.id AS "grantId" FROM github_grants g JOIN repository_jobs j ON j.grant_id=g.id AND j.actor_id=g.actor_id AND j.repo_id=g.repo_id AND j.workspace_id=g.workspace_id WHERE j.workspace_id=$1 AND j.repo_id=$2 AND j.lease_id=$3 AND j.lease_until>now()`,
          [job.workspaceId, job.repoId, job.lease],
        )
      ).rows[0]
    },
    async authorized(job: Claim) {
      const { rowCount } = await pool.query(
        `SELECT 1 FROM repository_jobs j JOIN members m ON m.workspace_id=j.workspace_id AND m.user_id=j.actor_id
     JOIN users u ON u.id=m.user_id WHERE j.workspace_id=$1 AND j.repo_id=$2 AND j.lease_id=$3 AND j.lease_until>now()
      AND u.disabled_at IS NULL AND m.revoked_at IS NULL AND m.role IN ('owner','admin') AND (j.grant_id IS NULL OR EXISTS(SELECT 1 FROM github_grants g WHERE g.id=j.grant_id AND g.actor_id=j.actor_id AND g.repo_id=j.repo_id AND g.workspace_id=j.workspace_id))`,
        [job.workspaceId, job.repoId, job.lease],
      )
      return rowCount === 1
    },
    async finish(job: Claim, result: Result) {
      return tx(async (c) => {
        const args = [job.workspaceId, job.repoId, job.generation]
        if (
          !(
            await c.query(
              "SELECT 1 FROM repositories WHERE workspace_id=$1 AND id=$2 AND generation=$3 AND status IN ('pending','active') FOR UPDATE",
              args,
            )
          ).rowCount
        )
          return false
        const {
          rows: [j],
        } = await c.query(
          'SELECT actor_id,grant_id FROM repository_jobs WHERE workspace_id=$1 AND repo_id=$2 AND generation=$3 AND lease_id=$4 AND lease_until>clock_timestamp() FOR UPDATE',
          [...args, job.lease],
        )
        if (!j) return false
        const scope = { workspaceId: job.workspaceId, userId: j.actor_id }
        const member = await c.query(
          `SELECT 1 FROM members m JOIN users u ON u.id=m.user_id WHERE m.workspace_id=$1 AND m.user_id=$2
      AND m.revoked_at IS NULL AND m.role IN ('owner','admin') AND u.disabled_at IS NULL FOR SHARE`,
          [job.workspaceId, j.actor_id],
        )
        if (
          j.grant_id &&
          !(
            await c.query(
              'SELECT 1 FROM github_grants WHERE id=$1 AND workspace_id=$2 AND repo_id=$3 AND actor_id=$4 FOR SHARE',
              [j.grant_id, job.workspaceId, job.repoId, j.actor_id],
            )
          ).rowCount
        )
          result = { failure: 'SOURCE_DENIED' }
        if (!member.rowCount) result = { failure: 'SOURCE_DENIED' }
        const failure = 'failure' in result ? result.failure : null
        let snapshot: string | null = null
        if ('files' in result) {
          snapshot = randomUUID()
          await c.query(
            'INSERT INTO snapshots(workspace_id,repo_id,generation,id,commit_oid,ref,index_version,stats) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',
            [
              ...args,
              snapshot,
              result.commit,
              job.ref,
              result.index?.version ?? 'manifest',
              result.index?.stats ?? null,
            ],
          )
          await c.query(
            `INSERT INTO snapshot_files(workspace_id,repo_id,snapshot_id,path,blob_oid) SELECT $1,$2,$3,path,oid FROM jsonb_to_recordset($4::jsonb) AS f(path text,oid text)`,
            [job.workspaceId, job.repoId, snapshot, JSON.stringify(result.files)],
          )
          if (result.index) {
            await publishIndex(c, job, snapshot, result.index)
            await inheritKnowledge(c, job, snapshot, result.index.parents ?? [])
          }
        }
        await c.query(
          'UPDATE repositories SET status=$4,current_snapshot_id=coalesce($5,current_snapshot_id) WHERE workspace_id=$1 AND id=$2 AND generation=$3',
          [...args, failure && !job.source ? 'failed' : 'active', snapshot],
        )
        const completed = await c.query(
          'UPDATE repository_jobs SET status=$4,lease_id=null,lease_until=null,failure_code=$5 WHERE workspace_id=$1 AND repo_id=$2 AND generation=$3 AND lease_id=$6 AND lease_until>clock_timestamp()',
          [...args, failure ? 'failed' : 'succeeded', failure, job.lease],
        )
        if (!completed.rowCount) throw Error('STALE_JOB')
        await audit(c, scope, 'repository.index', job.repoId, failure ? 'failed' : 'success')
        return true
      })
    },
  }
}
