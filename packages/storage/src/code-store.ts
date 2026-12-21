import { randomUUID } from 'node:crypto'
import type { Pool, PoolClient } from 'pg'
import type { RepositoryError } from './repositories'

export type IndexData = {
  parents?: string[]
  graph?: unknown
  version: string
  artifacts: {
    oid: string
    language: string
    content: string | null
    status: string
    symbols: {
      name: string
      kind: string
      line: number
      endLine: number
      startByte: number
      endByte: number
      owner: string
    }[]
  }[]
  languages: { oid: string; language: string; path: string }[]
  stats: {
    added: number
    modified: number
    deleted: number
    reused: number
    computed: number
    skipped: number
  }
}
type Scope = { workspaceId: string; userId: string; keys: string[]; repoId: string }
type Key = { workspaceId: string; repoId: string }
type Failure = new (status: number, code: string) => RepositoryError

// API 在成员、仓库和绑定世代有效的同一事务内取结果。外部网络调用不在事务内。
export function codeStore(pool: Pool, FailureType: Failure) {
  async function scoped<T>(
    s: Scope,
    fn: (c: PoolClient, current: string | null) => Promise<T>,
    write = false,
  ) {
    const c = await pool.connect()
    try {
      await c.query('BEGIN')
      const {
        rows: [r],
      } = await c.query<{ current_snapshot_id: string | null }>(
        `SELECT current_snapshot_id FROM repositories r
    JOIN members m ON m.workspace_id=r.workspace_id JOIN users u ON u.id=m.user_id
    WHERE r.workspace_id=$1 AND r.id=$2 AND r.mount_key=ANY($3::text[]) AND r.status='active'
    AND m.user_id=$4 AND m.role IN ('owner','admin') AND m.revoked_at IS NULL AND u.disabled_at IS NULL
    FOR SHARE OF m,u FOR ${write ? 'UPDATE' : 'SHARE'} OF r`,
        [s.workspaceId, s.repoId, s.keys, s.userId],
      )
      if (!r) throw new FailureType(404, 'NOT_FOUND')
      const result = await fn(c, r.current_snapshot_id)
      await c.query('COMMIT')
      return result
    } catch (error) {
      await c.query('ROLLBACK')
      throw error
    } finally {
      c.release()
    }
  }
  const fileColumns = `f.file_id AS "fileId",f.path,f.blob_oid AS oid,a.language,a.status`
  const from = `FROM snapshot_files f JOIN snapshots s ON s.workspace_id=f.workspace_id AND s.repo_id=f.repo_id AND s.id=f.snapshot_id
 LEFT JOIN code_artifacts a ON a.workspace_id=f.workspace_id AND a.repo_id=f.repo_id AND a.id=f.artifact_id`
  const where = 'f.workspace_id=$1 AND f.repo_id=$2 AND f.snapshot_id=$3'
  async function snapshot(c: PoolClient, args: string[]) {
    if (
      !(await c.query('SELECT 1 FROM snapshots WHERE workspace_id=$1 AND repo_id=$2 AND id=$3', args))
        .rowCount
    )
      throw new FailureType(404, 'NOT_FOUND')
  }
  return {
    async reindex(s: Scope, requestKey: string, ref: string, installation = false) {
      return scoped(
        s,
        async (c) => {
          const args = [s.workspaceId, s.repoId, s.userId, requestKey]
          const {
            rows: [prior],
          } = await c.query<{
            id: string
            repo_id: string
            requested_ref: string | null
            grant_id: string | null
          }>(
            'SELECT id,repo_id,requested_ref,grant_id FROM repository_jobs WHERE workspace_id=$1 AND actor_id=$2 AND request_key=$3',
            [s.workspaceId, s.userId, requestKey],
          )
          if (prior) {
            if (
              prior.repo_id !== s.repoId ||
              prior.requested_ref !== ref ||
              !!prior.grant_id !== installation
            )
              throw new FailureType(409, 'IDEMPOTENCY_CONFLICT')
            return { taskId: prior.id }
          }
          const grant = installation
            ? (
                await c.query(
                  `SELECT g.id FROM github_grants g JOIN repositories r ON r.id=g.repo_id AND r.workspace_id=g.workspace_id WHERE g.workspace_id=$1 AND g.repo_id=$2 AND g.actor_id=$3 AND g.remote_id=r.github->>'remoteId' AND lower(g.full_name)=r.github->>'fullName' FOR SHARE OF g`,
                  args.slice(0, 3),
                )
              ).rows[0]
            : null
          if (installation && !grant) throw new FailureType(403, 'GRANT_REQUIRED')
          const id = randomUUID()
          const inserted = await c.query(
            `INSERT INTO repository_jobs(workspace_id,repo_id,actor_id,request_key,id,generation,requested_ref,grant_id)
      SELECT workspace_id,id,$3,$4,$5,generation,$6,$7 FROM repositories WHERE workspace_id=$1 AND id=$2 ON CONFLICT DO NOTHING`,
            [...args, id, ref, grant?.id ?? null],
          )
          if (!inserted.rowCount) throw new FailureType(409, 'INDEX_IN_PROGRESS')
          await c.query(
            "insert into audit_events(workspace_id,actor_id,operation,target_ref,outcome) values($1,$2,'index.source',$3,'requested')",
            [s.workspaceId, s.userId, s.repoId],
          )
          return { taskId: id }
        },
        true,
      )
    },
    async history(s: Scope) {
      return scoped(s, async (c, current) => ({
        current,
        history: (
          await c.query(
            `SELECT id,ref,commit_oid AS commit,indexed_at AS "indexedAt",index_version AS version,stats FROM snapshots
     WHERE workspace_id=$1 AND repo_id=$2 ORDER BY indexed_at DESC,id`,
            [s.workspaceId, s.repoId],
          )
        ).rows,
      }))
    },
    async tree(s: Scope, snapshotId: string) {
      return scoped(s, async (c) => {
        const args = [s.workspaceId, s.repoId, snapshotId]
        await snapshot(c, args)
        return (
          await c.query(`SELECT ${fileColumns} ${from} WHERE ${where} ORDER BY f.path COLLATE "C"`, args)
        ).rows
      })
    },
    async file(s: Scope, snapshotId: string, fileId: string) {
      return scoped(s, async (c) => {
        const {
          rows: [row],
        } = await c.query<{
          content: string | null
          commit: string
          oid: string
          path: string
          symbols: IndexData['artifacts'][number]['symbols']
        }>(
          `SELECT ${fileColumns},a.content,coalesce(a.symbols,'[]') AS symbols,s.commit_oid AS commit ${from} WHERE ${where} AND f.file_id=$4`,
          [s.workspaceId, s.repoId, snapshotId, fileId],
        )
        if (!row) throw new FailureType(404, 'NOT_FOUND')
        return row
      })
    },
    async search(s: Scope, snapshotId: string, query: string, kind: 'text' | 'symbol' | 'path' | 'call') {
      return scoped(s, async (c) => {
        const args = [s.workspaceId, s.repoId, snapshotId]
        await snapshot(c, args)
        const mode =
          kind === 'path'
            ? { join: '', line: '1', end: '1', value: 'f.path', extra: '' }
            : kind === 'text'
              ? {
                  join: 'CROSS JOIN LATERAL string_to_table(a.content,chr(10)) WITH ORDINALITY AS l(val,n)',
                  line: 'l.n::int',
                  end: 'l.n::int',
                  value: 'l.val',
                  extra: '',
                }
              : {
                  join: 'CROSS JOIN LATERAL jsonb_array_elements(a.symbols) WITH ORDINALITY AS t(sym,n)',
                  line: "(sym->>'line')::int",
                  end: "(sym->>'endLine')::int",
                  value: "(sym->>'name')",
                  extra:
                    kind === 'symbol'
                      ? "AND sym->>'kind' NOT IN ('call','import','package','typeImport')"
                      : "AND sym->>'kind'='call'",
                }
        const display =
          kind === 'symbol' || kind === 'call'
            ? "concat_ws(' · ',sym->>'name',sym->>'kind',nullif(sym->>'owner',''))"
            : mode.value
        const rows = await c.query(
          `SELECT f.file_id AS "fileId",f.path,${mode.line} AS line,${mode.end} AS "endLine",left(${display},240) AS preview
      ${from} ${mode.join} WHERE ${where} ${mode.extra} AND strpos(lower(${mode.value}),lower($4))>0
      ORDER BY f.path COLLATE "C",line,${kind === 'symbol' || kind === 'call' ? 't.n' : 'f.file_id'} LIMIT 101`,
          [...args, query],
        )
        return { items: rows.rows.slice(0, 100), truncated: rows.rows.length > 100 }
      })
    },
    async graph(s: Scope, snapshotId: string) {
      return scoped(s, async (c) => {
        const {
          rows: [row],
        } = await c.query('SELECT graph FROM snapshots WHERE workspace_id=$1 AND repo_id=$2 AND id=$3', [
          s.workspaceId,
          s.repoId,
          snapshotId,
        ])
        if (!row) throw new FailureType(404, 'NOT_FOUND')
        return { graph: row.graph }
      })
    },
    async pin(job: Key & { lease: string }, commit: string) {
      const {
        rows: [r],
      } = await pool.query<{ pinned_commit: string }>(
        `UPDATE repository_jobs SET pinned_commit=coalesce(pinned_commit,$4)
    WHERE workspace_id=$1 AND repo_id=$2 AND lease_id=$3 AND lease_until>clock_timestamp() RETURNING pinned_commit`,
        [job.workspaceId, job.repoId, job.lease, commit],
      )
      if (!r || r.pinned_commit !== commit) throw Error('STALE_JOB')
    },
    async previous(job: Key, version: string) {
      const args = [job.workspaceId, job.repoId]
      const paths = await pool.query<{ path: string; oid: string }>(
        `SELECT f.path,f.blob_oid AS oid FROM repositories r JOIN snapshot_files f ON f.workspace_id=r.workspace_id AND f.repo_id=r.id AND f.snapshot_id=r.current_snapshot_id WHERE r.workspace_id=$1 AND r.id=$2`,
        args,
      )
      const cache = await pool.query<{
        oid: string
        language: string
        status: string
        size: number
        symbols: IndexData['artifacts'][number]['symbols']
      }>(
        'SELECT blob_oid AS oid,language,status,symbols,coalesce(octet_length(content),0) AS size FROM code_artifacts a WHERE workspace_id=$1 AND repo_id=$2 AND index_version=$3 AND EXISTS (SELECT 1 FROM repositories r JOIN snapshot_files sf ON r.workspace_id=sf.workspace_id AND r.id=sf.repo_id AND sf.snapshot_id=r.current_snapshot_id WHERE r.workspace_id=a.workspace_id AND r.id=a.repo_id AND sf.artifact_id=a.id)',
        [...args, version],
      )
      return { paths: paths.rows, cache: cache.rows }
    },
  }
}
export async function publishIndex(c: PoolClient, job: Key, snapshotId: string, data: IndexData) {
  const scope = [job.workspaceId, job.repoId]
  if (data.graph)
    await c.query('UPDATE snapshots SET graph=$4 WHERE workspace_id=$1 AND repo_id=$2 AND id=$3', [
      ...scope,
      snapshotId,
      JSON.stringify(data.graph),
    ])
  await c.query(
    `INSERT INTO code_artifacts(workspace_id,repo_id,index_version,blob_oid,language,content,status,symbols)
 SELECT $1,$2,$3,oid,language,content,status,symbols FROM jsonb_to_recordset($4) AS a(oid text,language text,content text,status text,symbols jsonb)
 ON CONFLICT DO NOTHING`,
    [...scope, data.version, JSON.stringify(data.artifacts)],
  )
  const updated = await c.query(
    `UPDATE snapshot_files f SET artifact_id=a.id FROM code_artifacts a,
 jsonb_to_recordset($4) AS l(path text,oid text,language text)
 WHERE f.workspace_id=$1 AND f.repo_id=$2 AND f.snapshot_id=$3 AND f.path=l.path AND f.blob_oid=l.oid
 AND a.workspace_id=f.workspace_id AND a.repo_id=f.repo_id AND a.index_version=$5 AND a.blob_oid=l.oid AND a.language=l.language`,
    [...scope, snapshotId, JSON.stringify(data.languages), data.version],
  )
  if (updated.rowCount !== data.languages.length) throw Error('INCOMPLETE_INDEX')
}
