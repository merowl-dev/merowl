import type { Pool, PoolClient } from 'pg'
import { randomUUID } from 'node:crypto'
type Member = { workspaceId: string; userId: string }
type Kind = 'event' | 'issues' | 'pulls'
type Job = {
  id: string
  kind: Kind
  repoId: string
  workspaceId: string
  userId: string
  lease: string
  attempts: number
  grantId: string | null
  version: number | null
  event: string | null
  sample: unknown
  delivery: string
}
type PullLink = { issueNumber: number; relation: string; source: string }
type PullFile = {
  path: string
  previousPath: string | null
  status: string
  additions: number
  deletions: number
  changes: number
  patch: string | null
  truncated: boolean
}
export type PullPush = {
  number: number
  title: string
  body: string
  state: 'open' | 'closed'
  merged: boolean
  draft: boolean
  author: string | null
  baseRef: string
  headRef: string
  baseSha: string
  headSha: string
  mergeBaseSha: string | null
  compareError: string | null
  filesTruncated: boolean
  totalFiles: number
  updatedAt: string
  links: PullLink[]
  files: PullFile[]
}
type Context = {
  remote: { fullName: string; remoteId: string; mountKey: string } | null
  grantId: string | null
  installation: string | null
  appId: string | null
  botId: string | null
  config: unknown
  mountKey: string
}
type Fail = new (status: number, code: string) => Error
const projection = `id,repo_id AS "repoId",kind,event,status,attempts,failure,result_count AS count,remaining,token_expires AS expires,grant_id IS NOT NULL AS installation,created_at AS "createdAt",finished_at AS "finishedAt"`
export function githubStore(pool: Pool, Fail: Fail) {
  async function tx<T>(fn: (c: PoolClient) => Promise<T>) {
    const c = await pool.connect()
    try {
      await c.query('BEGIN')
      const value = await fn(c)
      await c.query('COMMIT')
      return value
    } catch (e) {
      await c.query('ROLLBACK')
      throw e
    } finally {
      c.release()
    }
  }
  async function requireMember(c: PoolClient, s: Member) {
    if (
      !(
        await c.query(
          "SELECT 1 FROM members m JOIN users u ON u.id=m.user_id WHERE m.workspace_id=$1 AND m.user_id=$2 AND m.revoked_at IS NULL AND m.role IN ('owner','admin') AND u.disabled_at IS NULL FOR SHARE",
          [s.workspaceId, s.userId],
        )
      ).rowCount
    )
      throw new Fail(403, 'FORBIDDEN')
  }
  async function repo(c: PoolClient, s: Member, repoId: string, keys: string[]) {
    await requireMember(c, s)
    const row = (
      await c.query(
        `SELECT github FROM repositories WHERE workspace_id=$1 AND id=$2 AND status='active' AND mount_key=ANY($3::text[]) AND github IS NOT NULL FOR SHARE`,
        [s.workspaceId, repoId, keys],
      )
    ).rows[0]
    if (!row) throw new Fail(404, 'NOT_FOUND')
    return row.github
  }
  async function context(c: PoolClient, j: Job, keys: string[]) {
    await requireMember(c, j)
    const r = (
      await c.query<Context>(
        `SELECT r.github AS remote,r.mount_key AS "mountKey",g.id AS "grantId",g.app_id AS "appId",g.installation,g.bot_id AS "botId",b.config
 FROM repositories r LEFT JOIN github_grants g ON (r.workspace_id,r.id)=(g.workspace_id,g.repo_id) AND g.id=$4
 LEFT JOIN bot_repositories br ON (br.workspace_id,br.repo_id,br.bot_id)=(g.workspace_id,g.repo_id,g.bot_id)
 LEFT JOIN bots b ON b.workspace_id=br.workspace_id AND b.id=br.bot_id AND ($5::integer IS NULL OR b.version=$5)
 WHERE r.workspace_id=$1 AND r.id=$2 AND r.mount_key=ANY($3::text[]) AND r.status='active'
 AND ($4::uuid IS NULL OR (b.id IS NOT NULL AND g.actor_id=$6 AND (r.github IS NULL OR (g.remote_id=r.github->>'remoteId' AND lower(g.full_name)=r.github->>'fullName')))) FOR SHARE OF r`,
        [j.workspaceId, j.repoId, keys, j.grantId, j.version, j.userId],
      )
    ).rows[0]
    if (!r || (j.grantId && !r.grantId) || (j.kind !== 'event' && !r.remote))
      throw new Fail(403, 'SOURCE_DENIED')
    if (
      j.grantId &&
      !(await c.query('SELECT id FROM github_grants WHERE id=$1 FOR SHARE', [j.grantId])).rowCount
    )
      throw new Fail(403, 'SOURCE_DENIED')
    return r
  }
  async function owned(c: PoolClient, j: Job) {
    if (
      !(
        await c.query(
          "SELECT id FROM github_work WHERE id=$1 AND lease=$2 AND status='running' AND ready_at>now() FOR UPDATE",
          [j.id, j.lease],
        )
      ).rowCount
    )
      throw new Fail(409, 'STALE_JOB')
  }
  async function publishPulls(c: PoolClient, j: Job, pulls: PullPush[]) {
    if (!pulls.length) return
    const unique = [...new Map(pulls.map((p) => [p.number, p])).values()]
    const numbers = unique.map((p) => p.number)
    const rows = unique.map(({ links: _links, files: _files, ...p }) => p)
    await c.query(
      `INSERT INTO github_pulls(workspace_id,repo_id,number,title,body,state,merged,draft,author,base_ref,head_ref,base_sha,head_sha,merge_base_sha,compare_error,files_truncated,total_files,updated_at,fetched_at)
 SELECT $1,$2,number,title,body,state,merged,draft,author,"baseRef","headRef","baseSha","headSha","mergeBaseSha","compareError","filesTruncated","totalFiles","updatedAt",now()
 FROM jsonb_to_recordset($3::jsonb) AS x(number integer,title text,body text,state text,merged boolean,draft boolean,author text,"baseRef" text,"headRef" text,"baseSha" text,"headSha" text,"mergeBaseSha" text,"compareError" text,"filesTruncated" boolean,"totalFiles" integer,"updatedAt" timestamptz)
 ON CONFLICT (workspace_id,repo_id,number) DO UPDATE SET title=EXCLUDED.title,body=EXCLUDED.body,state=EXCLUDED.state,merged=EXCLUDED.merged,draft=EXCLUDED.draft,author=EXCLUDED.author,base_ref=EXCLUDED.base_ref,head_ref=EXCLUDED.head_ref,base_sha=EXCLUDED.base_sha,head_sha=EXCLUDED.head_sha,
 merge_base_sha=CASE WHEN EXCLUDED.state='open' THEN EXCLUDED.merge_base_sha ELSE github_pulls.merge_base_sha END,
 compare_error=CASE WHEN EXCLUDED.state='open' THEN EXCLUDED.compare_error ELSE github_pulls.compare_error END,
 files_truncated=CASE WHEN EXCLUDED.state='open' THEN EXCLUDED.files_truncated ELSE github_pulls.files_truncated END,
 total_files=CASE WHEN EXCLUDED.state='open' THEN EXCLUDED.total_files ELSE github_pulls.total_files END,
 updated_at=EXCLUDED.updated_at,fetched_at=now()`,
      [j.workspaceId, j.repoId, JSON.stringify(rows)],
    )
    const links = unique.flatMap((p) =>
      p.links.map((l) => ({
        pullNumber: p.number,
        issueNumber: l.issueNumber,
        relation: l.relation,
        source: l.source,
      })),
    )
    await c.query(
      'DELETE FROM github_pull_links WHERE workspace_id=$1 AND repo_id=$2 AND pull_number=ANY($3::integer[])',
      [j.workspaceId, j.repoId, numbers],
    )
    if (links.length)
      await c.query(
        `INSERT INTO github_pull_links(workspace_id,repo_id,pull_number,issue_number,relation,source)
 SELECT $1,$2,"pullNumber","issueNumber",relation,source FROM jsonb_to_recordset($3::jsonb) AS x("pullNumber" integer,"issueNumber" integer,relation text,source text)`,
        [j.workspaceId, j.repoId, JSON.stringify(links)],
      )
    // 关闭或合并的 PR 不再调用 compare，保留上次已抓取的差异供历史报告核对。
    const open = unique.filter((p) => p.state === 'open')
    const openNumbers = open.map((p) => p.number)
    const files = open.flatMap((p) =>
      p.files.map((f) => ({
        pullNumber: p.number,
        path: f.path,
        previousPath: f.previousPath,
        status: f.status,
        additions: f.additions,
        deletions: f.deletions,
        changes: f.changes,
        patch: f.patch,
        truncated: f.truncated,
      })),
    )
    if (openNumbers.length)
      await c.query(
        'DELETE FROM github_pull_files WHERE workspace_id=$1 AND repo_id=$2 AND pull_number=ANY($3::integer[])',
        [j.workspaceId, j.repoId, openNumbers],
      )
    if (files.length)
      await c.query(
        `INSERT INTO github_pull_files(workspace_id,repo_id,pull_number,path,previous_path,status,additions,deletions,changes,patch,truncated)
 SELECT $1,$2,"pullNumber",path,"previousPath",status,additions,deletions,changes,patch,truncated FROM jsonb_to_recordset($3::jsonb) AS x("pullNumber" integer,path text,"previousPath" text,status text,additions integer,deletions integer,changes integer,patch text,truncated boolean)`,
        [j.workspaceId, j.repoId, JSON.stringify(files)],
      )
  }
  return {
    dashboard: (s: Member, keys: string[]) =>
      tx(async (c) => {
        await requireMember(c, s)
        const args = [s.workspaceId, keys]
        const jobs = (
          await c.query(
            `SELECT ${projection} FROM github_work WHERE workspace_id=$1 AND repo_id IN (SELECT id FROM repositories WHERE workspace_id=$1 AND mount_key=ANY($2::text[]) AND status<>'revoked') ORDER BY created_at DESC LIMIT 80`,
            args,
          )
        ).rows
        const grants = (
          await c.query(
            `SELECT repo_id AS "repoId",installation,remote_id AS "remoteId",checked_at AS "checkedAt" FROM github_grants WHERE workspace_id=$1 AND repo_id IN (SELECT id FROM repositories WHERE workspace_id=$1 AND mount_key=ANY($2::text[]) AND status='active')`,
            args,
          )
        ).rows
        return { jobs, grants }
      }),
    issues: (s: Member, repoId: string, keys: string[], number?: number) =>
      tx(async (c) => {
        await repo(c, s, repoId, keys)
        const { rows } = await c.query(
          `SELECT number,state,title,labels,author,updated_at AS "updatedAt",CASE WHEN $3::integer IS NULL THEN '' ELSE body END AS body FROM github_issues WHERE workspace_id=$1 AND repo_id=$2 AND ($3::integer IS NULL OR number=$3) ORDER BY updated_at DESC,number DESC`,
          [s.workspaceId, repoId, number],
        )
        if (number && !rows.length) throw new Fail(404, 'NOT_FOUND')
        return rows
      }),
    enqueue: (
      s: Member,
      repoId: string,
      keys: string[],
      key: string,
      app: boolean,
      kind: 'issues' | 'pulls' = 'issues',
    ) =>
      tx(async (c) => {
        const remote = await repo(c, s, repoId, keys)
        const grant = app
          ? (
              await c.query(
                'SELECT id FROM github_grants WHERE workspace_id=$1 AND repo_id=$2 AND remote_id=$3 AND lower(full_name)=$4 AND actor_id=$5 FOR SHARE',
                [s.workspaceId, repoId, remote.remoteId, remote.fullName, s.userId],
              )
            ).rows[0]
          : null
        if (app && !grant) throw new Fail(403, 'GRANT_REQUIRED')
        const args = [s.workspaceId, repoId, key, s.userId, grant?.id ?? null, kind]
        const created = await c.query(
          "INSERT INTO github_work(workspace_id,repo_id,delivery,actor_id,grant_id,kind) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING RETURNING id",
          args,
        )
        if (created.rowCount) return created.rows[0]
        const prior = await c.query(
          "SELECT id FROM github_work WHERE workspace_id=$1 AND repo_id=$2 AND delivery=$3 AND actor_id=$4 AND grant_id IS NOT DISTINCT FROM $5 AND kind=$6",
          args,
        )
        if (!prior.rowCount) throw new Fail(409, 'SYNC_IN_PROGRESS')
        return prior.rows[0]
      }),
    claim: async () =>
      (
        await pool.query<Job>(
          `WITH next AS (SELECT id FROM github_work WHERE status IN ('running','queued') AND ready_at<=now() ORDER BY ready_at LIMIT 1 FOR UPDATE SKIP LOCKED)
 UPDATE github_work w SET status='running',lease=$1,attempts=attempts+1,ready_at=now()+interval '2 minutes' FROM next WHERE w.id=next.id RETURNING w.id,w.workspace_id AS "workspaceId",w.actor_id AS "userId",w.repo_id AS "repoId",w.grant_id AS "grantId",w.kind,w.event,w.delivery,w.sample,w.version,w.attempts,w.lease`,
          [randomUUID()],
        )
      ).rows[0],
    context: (j: Job, keys: string[]) =>
      tx(async (c) => {
        await owned(c, j)
        return context(c, j, keys)
      }),
    publish: (
      j: Job,
      keys: string[],
      result:
        | { issues: unknown[]; remaining: number | null; expires: string | null }
        | { pulls: PullPush[]; remaining: number | null; expires: string | null }
        | { plan: object; matched: boolean },
    ) =>
      tx(async (c) => {
        await owned(c, j)
        const source = await context(c, j, keys)
        if ('issues' in result) {
          await c.query('DELETE FROM github_issues WHERE workspace_id=$1 AND repo_id=$2', [
            j.workspaceId,
            j.repoId,
          ])
          await c.query(
            `INSERT INTO github_issues(workspace_id,repo_id,number,title,state,labels,author,body,updated_at)
 SELECT $1,$2,number,title,state,labels,author,body,"updatedAt" FROM jsonb_to_recordset($3::jsonb) AS x(number integer,title text,state text,labels jsonb,author text,body text,"updatedAt" timestamptz)`,
            [j.workspaceId, j.repoId, JSON.stringify(result.issues)],
          )
          if (
            process.env.MEROWL_GITHUB_AUTO_ANALYZE === '1' &&
            source.botId &&
            j.sample &&
            typeof j.sample === 'object' &&
            'number' in j.sample &&
            Number.isSafeInteger(j.sample.number)
          ) {
            await c.query(
              `INSERT INTO issue_auto(workspace_id,repo_id,number,issue_time,actor_id,bot_id,version,grant_id)
 SELECT i.workspace_id,i.repo_id,i.number,i.updated_at,$4,b.id,b.version,$7 FROM github_issues i JOIN bots b ON b.workspace_id=i.workspace_id AND b.id=$5
 WHERE i.workspace_id=$1 AND i.repo_id=$2 AND i.number=$3 AND i.state='open' AND b.version=$6 AND b.enabled AND b.config->>'mode'='auto' AND b.config->'rules'->>'autoIssue'='true' ON CONFLICT DO NOTHING`,
              [j.workspaceId, j.repoId, j.sample.number, j.userId, source.botId, j.version, j.grantId],
            )
          }
        } else if ('pulls' in result) {
          await publishPulls(c, j, result.pulls)
        } else {
          await c.query(
            "INSERT INTO bot_events(workspace_id,repo_id,bot_id,version,kind,delivery,event,plan) VALUES($1,$2,$3,$4,'github',$5,$6,$7) ON CONFLICT DO NOTHING",
            [
              j.workspaceId,
              j.repoId,
              source.botId,
              j.version,
              j.delivery,
              j.event,
              JSON.stringify(result.plan),
            ],
          )
          if (result.matched && source.remote && j.event?.startsWith('issue'))
            await c.query(
              "INSERT INTO github_work(workspace_id,repo_id,delivery,actor_id,grant_id,kind,sample,version,bot_id) VALUES($1,$2,$3,$4,$5,'issues',$6,$7,$8) ON CONFLICT DO NOTHING",
              [
                j.workspaceId,
                j.repoId,
                j.delivery,
                j.userId,
                j.grantId,
                JSON.stringify({
                  number:
                    j.sample &&
                    typeof j.sample === 'object' &&
                    'number' in j.sample &&
                    ['issues.opened', 'issues.reopened'].includes(j.event ?? '')
                      ? j.sample.number
                      : null,
                }),
                j.version,
                source.botId,
              ],
            )
          else if (result.matched && source.remote && j.event?.startsWith('pull_request'))
            await c.query(
              "INSERT INTO github_work(workspace_id,repo_id,delivery,actor_id,grant_id,kind,sample,version,bot_id) VALUES($1,$2,$3,$4,$5,'pulls',$6,$7,$8) ON CONFLICT DO NOTHING",
              [
                j.workspaceId,
                j.repoId,
                j.delivery,
                j.userId,
                j.grantId,
                JSON.stringify({ pull: true }),
                j.version,
                source.botId,
              ],
            )
        }
        const list =
          'issues' in result ? result.issues : 'pulls' in result ? result.pulls : undefined
        const remaining = 'issues' in result ? result.remaining : 'pulls' in result ? result.remaining : null
        const expires = 'issues' in result ? result.expires : 'pulls' in result ? result.expires : null
        await c.query(
          "UPDATE github_work SET status='done',finished_at=now(),sample=NULL,lease=NULL,result_count=$2,remaining=$3,token_expires=$4,failure=NULL WHERE id=$1",
          [
            j.id,
            list ? list.length : Number('matched' in result ? result.matched : 0),
            remaining,
            expires,
          ],
        )
      }),
    fail: async (j: Job, reason: string, retry: boolean) => {
      await pool.query(
        `UPDATE github_work SET status=CASE WHEN $3 THEN 'queued' ELSE 'failed' END,ready_at=now()+interval '20 seconds',finished_at=CASE WHEN $3 THEN NULL ELSE now() END,lease=NULL,failure=$4,sample=CASE WHEN $3 THEN sample ELSE NULL END WHERE id=$1 AND lease=$2`,
        [j.id, j.lease, retry && j.attempts < 3, reason],
      )
    },
  }
}
