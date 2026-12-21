import type { Pool, PoolClient } from 'pg'
import { createHash } from 'node:crypto'
export type IssueStamp = { number: number; updatedAt: string; digest: string; grantId?: string }
type Source = { workspaceId: string; repoId: string; snapshotId: string; userId: string }
type Fail = new (status: number, code: string) => Error
// 公开回复必须复核完整原文，不能只依赖截断或可编辑的分析问题。
function restricted(item: { title: string; body: string | null }) {
  return /漏洞|凭证泄露|密钥泄露|vulnerability|CVE-\d|credential leak|security vulnerability|github_pat_|gh[pousr]_|-----BEGIN/i.test(
    item.title + '\\n' + (item.body ?? ''),
  )
}
export function fingerprint(item: {
  title: string
  body: string | null
  state: string
  updatedAt: Date | string
}) {
  return createHash('sha256')
    .update(JSON.stringify([item.title, item.body ?? '', item.state, new Date(item.updatedAt).toISOString()]))
    .digest('hex')
}
export async function validateIssue(
  c: PoolClient,
  s: Source,
  issue: { number: number; updatedAt: string; digest?: string; grantId?: string },
  Failure: Fail,
) {
  const row = (
    await c.query<{ title: string; body: string; state: string; updatedAt: Date }>(
      `SELECT i.title,i.body,i.state,i.updated_at AS "updatedAt" FROM github_issues i JOIN repositories r ON r.workspace_id=i.workspace_id AND r.id=i.repo_id WHERE i.workspace_id=$1 AND i.repo_id=$2 AND i.number=$3 AND r.status='active' AND r.github IS NOT NULL AND r.current_snapshot_id=$4 FOR SHARE`,
      [s.workspaceId, s.repoId, issue.number, s.snapshotId],
    )
  ).rows[0]
  if (!row || row.updatedAt.toISOString() !== issue.updatedAt || row.state !== 'open')
    throw new Failure(409, 'ISSUE_STALE')
  const digest = fingerprint(row)
  if (issue.digest && issue.digest !== digest) throw new Failure(409, 'ISSUE_STALE')
  if (
    issue.grantId &&
    !(
      await c.query(
        'SELECT 1 FROM github_grants WHERE workspace_id=$1 AND repo_id=$2 AND id=$3 AND actor_id=$4 FOR SHARE',
        [s.workspaceId, s.repoId, issue.grantId, s.userId],
      )
    ).rowCount
  )
    throw new Failure(403, 'GRANT_REQUIRED')
  return { ...issue, digest, restricted: restricted(row) }
}
type Change =
  | {
      version: number
      action: 'submit'
      reviewer?: string
      kind: string
      priority: string
      reply: string
      labels: string[]
    }
  | { version: number; action: 'approve' | 'reject' | 'verify'; note: string }
  | { version: number; action: 'publish'; confirmed: true }
type Member = { workspaceId: string; repoId: string; userId: string; keys: string[] }
type Row = {
  id: string
  number: number
  analysisId: string
  snapshotId: string
  kind: string
  priority: string
  labels: string[]
  reply: string
  status: string
  version: number
  updatedAt: string
  stamp: IssueStamp
  bot: { id: string; version: number } | null
  ownerId: string
  reviewer: string | null
  initialKind: string
}
const select = `SELECT i.actor_id AS "ownerId",d.content->>'reviewer' AS reviewer,i.id,i.number,i.analysis_id AS "analysisId",i.snapshot_id AS "snapshotId",i.kind,i.priority,i.labels,i.reply,i.status,i.version,i.updated_at AS "updatedAt",q.context->'issue' AS stamp,q.bot,q.result->'triage'->>'kind' AS "initialKind"
 FROM issue_cases i JOIN code_questions q ON q.analysis_id=i.analysis_id AND q.phase='report'
 LEFT JOIN issue_decisions d ON d.case_id=i.id AND d.version=i.version AND d.action='submit'
 WHERE i.workspace_id=$1 AND i.repo_id=$2 AND (i.actor_id=$3::uuid OR (i.status='review' AND d.content->>'reviewer'=$3::uuid::text))`
const params = (s: Member) => [s.workspaceId, s.repoId, s.userId]
async function authorize(c: PoolClient, s: Member, Failure: Fail) {
  if (
    !(
      await c.query(
        `SELECT 1 FROM repositories r JOIN members m ON m.workspace_id=r.workspace_id JOIN users u ON u.id=m.user_id WHERE r.workspace_id=$1 AND r.id=$2 AND m.user_id=$3 AND r.mount_key=ANY($4::text[]) AND r.status='active' AND m.revoked_at IS NULL AND m.role IN ('owner','admin') AND u.disabled_at IS NULL FOR SHARE`,
        [...params(s), s.keys],
      )
    ).rowCount
  )
    throw new Failure(403, 'FORBIDDEN')
}
export async function writeGrant(c: PoolClient, s: Member, row: Row, Failure: Fail) {
  if (
    !row.bot ||
    (!row.labels.length && !row.reply) ||
    row.initialKind === 'security' ||
    row.kind === 'security'
  )
    throw new Failure(403, 'PUBLISH_DENIED')
  const grant = (
    await c.query<{
      grantId: string
      appId: string
      installation: string
      remote: { remoteId: string; fullName: string; mountKey: string }
    }>(
      `SELECT g.id AS "grantId",g.app_id AS "appId",g.installation,r.github AS remote FROM github_grants g JOIN repositories r ON r.id=g.repo_id AND r.workspace_id=g.workspace_id JOIN bot_repositories br ON br.workspace_id=g.workspace_id AND br.repo_id=g.repo_id AND br.bot_id=g.bot_id JOIN bots b ON b.id=g.bot_id AND b.workspace_id=g.workspace_id
 WHERE g.workspace_id=$1 AND g.repo_id=$2 AND g.actor_id=$3 AND g.bot_id=$4 AND b.version=$5 AND b.enabled AND b.config->>'mode'<>'observe' AND g.permissions->>'issues'='write' AND g.remote_id=r.github->>'remoteId' AND lower(g.full_name)=r.github->>'fullName' AND (NOT $6 OR b.config->'permissions'->>'comment'='true') AND (NOT $7 OR b.config->'permissions'->>'label'='true') FOR SHARE`,
      [...params(s), row.bot.id, row.bot.version, !!row.reply, !!row.labels.length],
    )
  ).rows[0]
  if (!grant) throw new Failure(403, 'PUBLISH_DENIED')
  return grant
}
export function issueStore(pool: Pool, Failure: Fail) {
  async function tx<T>(s: Member, fn: (c: PoolClient) => Promise<T>) {
    const c = await pool.connect()
    try {
      await c.query('BEGIN')
      await authorize(c, s, Failure)
      const v = await fn(c)
      await c.query('COMMIT')
      return v
    } catch (e) {
      await c.query('ROLLBACK')
      if (e instanceof Error && 'code' in e && e.code === '23505') throw new Failure(409, 'STATE_DENIED')
      throw e
    } finally {
      c.release()
    }
  }
  async function complete(id: string, action: 'published' | 'blocked' | 'partial' | 'uncertain') {
    // 仅确定未发出写请求时才允许再次手动发布。
    await pool.query(
      `WITH changed AS (
          UPDATE issue_cases SET status=CASE $2::text WHEN 'published' THEN 'published' WHEN 'blocked' THEN 'approved' ELSE 'unknown' END,
          version=version+1,updated_at=now() WHERE id=$1 AND status='unknown' RETURNING *
        ) INSERT INTO issue_decisions(case_id,version,actor_id,action,note,content)
        SELECT id,version,actor_id,$2,'',jsonb_build_object('status',status) FROM changed`,
      [id, action],
    )
  }
  return {
    reviewers: (s: Member) =>
      tx(
        s,
        async (c) =>
          (
            await c.query<{ id: string; login: string }>(
              "SELECT u.id,u.login FROM users u JOIN members m ON m.user_id=u.id WHERE m.workspace_id=$1 AND m.role IN ('owner','admin') AND m.revoked_at IS NULL AND u.disabled_at IS NULL ORDER BY u.login",
              [s.workspaceId],
            )
          ).rows,
      ),
    list: (s: Member) =>
      tx(s, async (c) => {
        const cases = (
          await c.query<Row>(
            select + " ORDER BY (i.status='review') DESC,i.updated_at DESC LIMIT 100",
            params(s),
          )
        ).rows
        const issues = (
          await c.query<{
            number: number
            title: string
            body: string
            state: string
            updatedAt: Date
            snapshot: string
          }>(
            `SELECT i.number,i.title,i.body,i.state,i.updated_at AS "updatedAt",r.current_snapshot_id AS snapshot FROM github_issues i JOIN repositories r ON r.id=i.repo_id AND r.workspace_id=i.workspace_id WHERE i.workspace_id=$1 AND i.repo_id=$2 AND i.number=ANY($3::integer[])`,
            [s.workspaceId, s.repoId, cases.map((x) => x.number)],
          )
        ).rows
        const log = (
          await c.query<{ id: string; action: string; version: number; note: string; time: string }>(
            'SELECT case_id AS id,action,version,note,created_at AS time FROM issue_decisions WHERE case_id=ANY($1::uuid[]) ORDER BY version DESC',
            [cases.map((x) => x.id)],
          )
        ).rows
        return cases.map(({ bot, initialKind, stamp, ...row }) => {
          const item = issues.find((x) => x.number === row.number)
          return {
            ...row,
            mine: row.ownerId === s.userId,
            assigned: row.reviewer === s.userId,
            restricted: initialKind === 'security' || (!!item && restricted(item)),
            stale:
              !item ||
              item.state !== 'open' ||
              item.snapshot !== row.snapshotId ||
              fingerprint(item) !== stamp.digest,
            decisions: log.filter(
              (x) => x.id === row.id && (row.ownerId === s.userId || x.version === row.version),
            ),
          }
        })
      }),
    change: (s: Member, id: string, d: Change) =>
      tx(s, async (c) => {
        const row = (await c.query<Row>(select + ' AND i.id=$4 FOR UPDATE OF i', [...params(s), id])).rows[0]
        if (!row) throw new Failure(404, 'NOT_FOUND')
        if (row.version !== d.version) throw new Failure(409, 'VERSION_MISMATCH')
        if (row.ownerId !== s.userId && !['approve', 'reject'].includes(d.action))
          throw new Failure(403, 'FORBIDDEN')
        if (d.action === 'approve' && row.reviewer && row.reviewer !== s.userId)
          throw new Failure(403, 'FORBIDDEN')
        if (d.action === 'submit' && d.reviewer) {
          const valid = await c.query(
            "SELECT 1 FROM members m JOIN users u ON u.id=m.user_id WHERE m.workspace_id=$1 AND m.user_id=$2 AND m.role IN ('owner','admin') AND m.revoked_at IS NULL AND u.disabled_at IS NULL FOR SHARE",
            [s.workspaceId, d.reviewer],
          )
          if (!valid.rowCount) throw new Failure(422, 'INVALID_REVIEWER')
        }
        if (d.action === 'verify') {
          if (
            row.status !== 'unknown' ||
            !(
              await c.query(
                "SELECT 1 FROM issue_cases WHERE id=$1 AND updated_at <= now()-interval '10 minutes'",
                [id],
              )
            ).rowCount
          )
            throw new Failure(409, 'STATE_DENIED')
        } else {
          const source = await validateIssue(
            c,
            { ...s, userId: row.ownerId, snapshotId: row.snapshotId },
            row.stamp,
            Failure,
          )
          if (source.restricted) throw new Failure(422, 'UNSAFE_REPLY')
        }
        let next: string
        if (d.action === 'verify') next = 'published'
        else if (d.action === 'submit' && ['draft', 'rejected'].includes(row.status)) {
          if (
            row.initialKind === 'security' ||
            d.kind === 'security' ||
            (!d.reply && !d.labels.length) ||
            /(@|https?:|gh[pousr]_|github_pat_|sk-|-----BEGIN|<[^>]*>|!\[)/i.test(d.reply)
          )
            throw new Failure(422, 'UNSAFE_REPLY')
          next = 'review'
        } else if (row.status === 'review' && (d.action === 'approve' || d.action === 'reject'))
          next = d.action === 'approve' ? 'approved' : 'rejected'
        else if (
          row.status === 'approved' &&
          d.action === 'publish' &&
          process.env.MEROWL_GITHUB_ALLOW_ISSUE_WRITES === '1'
        ) {
          await writeGrant(c, s, row, Failure)
          next = 'publishing'
        } else throw new Failure(409, 'STATE_DENIED')
        const value = d.action === 'submit' ? d : row
        await c.query(
          'UPDATE issue_cases SET status=$2,version=version+1,kind=$3,priority=$4,labels=$5,reply=$6,updated_at=now() WHERE id=$1',
          [id, next, value.kind, value.priority, JSON.stringify(value.labels), value.reply],
        )
        await c.query(
          'INSERT INTO issue_decisions(case_id,version,actor_id,action,note,content) VALUES($1,$2,$3,$4,$5,$6)',
          [
            id,
            d.version + 1,
            s.userId,
            d.action,
            'note' in d ? d.note : '',
            JSON.stringify({
              reviewer: d.action === 'submit' ? (d.reviewer ?? s.userId) : undefined,
              kind: value.kind,
              priority: value.priority,
              labels: value.labels,
              reply: value.reply,
            }),
          ],
        )
        await c.query(
          "INSERT INTO audit_events(workspace_id,actor_id,operation,target_ref,outcome) VALUES($1,$2,$3,$4,'success')",
          [s.workspaceId, s.userId, 'issue.' + d.action, id],
        )
        return { version: d.version + 1, status: next }
      }),
    async take(keys: (id: string) => string[]) {
      if (process.env.MEROWL_GITHUB_ALLOW_ISSUE_WRITES !== '1') return
      const candidate = (
        await pool.query<{ id: string; workspaceId: string; repoId: string; userId: string }>(
          `UPDATE issue_cases SET status='unknown',updated_at=now() WHERE id=(SELECT id FROM issue_cases WHERE status='publishing' ORDER BY updated_at LIMIT 1 FOR UPDATE SKIP LOCKED) RETURNING id,workspace_id AS "workspaceId",repo_id AS "repoId",actor_id AS "userId"`,
        )
      ).rows[0]
      if (!candidate) return
      try {
        const s = { ...candidate, keys: keys(candidate.workspaceId) }
        return await tx(s, async (c) => {
          const row = (
            await c.query<Row>(select + " AND i.id=$4 AND i.status='unknown'", [...params(s), s.id])
          ).rows[0]
          if (!row) return
          await validateIssue(c, { ...s, snapshotId: row.snapshotId }, row.stamp, Failure)
          return { row, grant: await writeGrant(c, s, row, Failure) }
        })
      } catch (e) {
        await complete(candidate.id, 'blocked')
        throw e
      }
    },
    complete,
  }
}
