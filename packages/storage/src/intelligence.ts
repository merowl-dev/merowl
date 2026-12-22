import { validateIssue, type IssueStamp } from './issues'
import { intake, eligible } from './intake'
import type { Pool, PoolClient } from 'pg'
import { policy, policyLock, checkBinding, recordHold, purpose } from './policy'
import { robots, checkRobot, checkBotBudget, type Ref, type BotStamp } from './bots'
import { conflicts, rankKnowledge, type Pair, type Rule } from './ranking'
type Change =
  | (Pair & { action: 'resolve'; outcome: 'first' | 'second' | 'both' | 'neither'; note: string })
  | {
      action: 'confirm'
      kind: Rule['kind']
      body: string
      questionId?: string
      material?: { id: string; line: number }
      source?: { fileId: string; line: number }
    }
  | { action: 'review'; id: string; version: number; body: string; source?: { fileId: string; line: number } }
  | { action: 'edit'; id: string; version: number; body: string }
  | { action: 'retire'; id: string; version: number }
  | { action: 'dismiss'; id: string }
type Member = { workspaceId: string; userId: string }
type Scope = Member & { repoId: string; keys: string[] }
export type Snapshot = Scope & { snapshotId: string }
type Rate = { input: string; output: string }
export type AIModel = Rate & {
  issueTask?: boolean
  bot?: BotStamp | null
  id: string
  model: string
  endpoint: string
  credentialId?: string | null
  credentialVersion?: number
  secret: string | null
  budget: string
  enabled: boolean
}
type Snippet = { fileId: string; path: string; oid: string; line: number; endLine: number; excerpt: string }
export type Proof = Snippet & { digest: string; id: string }
export type InvestigationContext = {
  reviewer?: {
    id: string
    model: string
    endpoint: string
    primary: string
    input?: string
    output?: string
    credentialVersion: number
    version: number
  }
  adaptive?: boolean
  issue?: IssueStamp
  materialId?: string | null
  mode?: 'extract' | 'knowledge'
  knowledge?: Rule[]
  automatic: boolean
  endpoint: string
  model: string
  limit: string
  plan?: { hypothesis: string; tool: 'symbol' | 'call' | 'text' | 'related'; query: string; check: string }
  trace?: string[]
}
type Next = {
  refine?: boolean
  id: string
  estimate: number
  ceiling: number
  reserved: string
  evidence: Proof[]
  context: InvestigationContext
}
type Ready = {
  issueTask?: boolean
  bot?: BotStamp | null
  phase: 'plan' | 'refine' | 'report' | null
  analysisId: string | null
  context: InvestigationContext | null
  scope: Snapshot
  id: string
  workspaceId: string
  modelId: string
  question: string
  evidence: Proof[]
  mount: string
  endpoint: string
  model: string
  credentialId?: string | null
  credentialVersion?: number
  secret: string | null
  input: string
  output: string
}
type Bill = { cost: string | null; input: number | null; output: number | null }
type Finish = Bill & {
  questions?: string[]
  next?: Next
  result?: object
  answer?: string
  citations?: string[]
  failure?: string
}
type Failure = new (status: number, code: string) => Error
const fields = `id,endpoint,model,input,output,budget,spent,held,enabled,credential_id AS "credentialId",credential_id IS NOT NULL AS "hasKey"`
const details = `id,bot,phase,analysis_id AS "analysisId",context,result,model_id AS "modelId",question,status,evidence,estimate,ceiling,reserved,expires,answer,citations,input_tokens AS "inputTokens",output_tokens AS "outputTokens",cost,failure`
export function intelligenceStore(pool: Pool, Fail: Failure) {
  async function tx<T>(f: (c: PoolClient) => Promise<T>) {
    const c = await pool.connect()
    try {
      await c.query('BEGIN')
      const value = await f(c)
      await c.query('COMMIT')
      return value
    } catch (e) {
      await c.query('ROLLBACK')
      throw e
    } finally {
      c.release()
    }
  }
  async function guard(c: PoolClient, s: Member) {
    const result = await c.query(
      `SELECT 1 FROM members m JOIN users u ON u.id=m.user_id WHERE m.workspace_id=$1 AND m.user_id=$2 AND m.revoked_at IS NULL AND m.role IN ('owner','admin') AND u.disabled_at IS NULL FOR SHARE`,
      [s.workspaceId, s.userId],
    )
    if (!result.rowCount) throw new Fail(403, 'FORBIDDEN')
  }
  async function scope(c: PoolClient, s: Snapshot) {
    await guard(c, s)
    const {
      rows: [r],
    } = await c.query<{ mount_key: string }>(
      `SELECT r.mount_key FROM repositories r JOIN snapshots ss ON ss.workspace_id=r.workspace_id AND ss.repo_id=r.id AND ss.generation=r.generation
 WHERE r.workspace_id=$1 AND r.id=$2 AND ss.id=$3 AND r.status='active' AND r.mount_key=ANY($4::text[]) AND ss.index_version<>'manifest' FOR SHARE`,
      [s.workspaceId, s.repoId, s.snapshotId, s.keys],
    )
    if (!r) throw new Fail(404, 'NOT_FOUND')
    return r.mount_key
  }
  async function model(c: PoolClient, s: Snapshot, id: string, task: string, expected?: number) {
    await policyLock(c, s.workspaceId)
    await checkBinding(c, s, task, id, Fail)
    const {
      rows: [row],
    } = await c.query<AIModel>(
      `SELECT m.id,m.endpoint,m.model,k.secret,m.input,m.output,m.budget,m.enabled,m.credential_id AS "credentialId",coalesce(k.version,1) AS "credentialVersion" FROM ai_models m LEFT JOIN ai_credentials k ON k.workspace_id=m.workspace_id AND k.id=m.credential_id WHERE m.workspace_id=$1 AND m.id=$2 AND m.deleted_at IS NULL AND (m.credential_id IS NULL OR k.enabled) FOR UPDATE OF m`,
      [s.workspaceId, id],
    )
    if (!row || !row.enabled) throw new Fail(409, 'MODEL_DISABLED')
    if (expected !== undefined && expected !== row.credentialVersion)
      throw new Fail(409, 'CREDENTIAL_CHANGED')
    return row
  }
  async function reviewRoute(c: PoolClient, s: Snapshot, primary: string) {
    const route = (
      await c.query<{ model_id: string; version: number }>(
        "SELECT model_id,version FROM ai_routes WHERE workspace_id=$1 AND repo_id=$2 AND task='issue_review' AND model_id IS NOT NULL",
        [s.workspaceId, s.repoId],
      )
    ).rows[0]
    if (!route) return
    const target = await model(c, s, route.model_id, 'issue_review')
    if (target.id === primary) throw new Fail(409, 'REVIEW_MODEL_DENIED')
    return {
      id: target.id,
      model: target.model,
      endpoint: target.endpoint,
      primary,
      input: target.input,
      output: target.output,
      credentialVersion: target.credentialVersion ?? 1,
      version: route.version,
    }
  }
  async function verifyReview(c: PoolClient, s: Snapshot, context: InvestigationContext, modelId: string) {
    const stamp = context.reviewer
    if (!stamp) return modelId
    const target = await reviewRoute(c, s, stamp.primary)
    if (
      !target ||
      target.id !== modelId ||
      target.version !== stamp.version ||
      target.endpoint !== stamp.endpoint ||
      target.model !== stamp.model
    )
      throw new Fail(409, 'BINDING_CHANGED')
    await model(c, s, stamp.primary, 'issue')
    return stamp.primary
  }
  async function log(c: PoolClient, s: Member, op: string, id: string) {
    await c.query(
      "INSERT INTO audit_events(workspace_id,actor_id,operation,target_ref,outcome) VALUES($1,$2,$3,$4,'success')",
      [s.workspaceId, s.userId, op, id],
    )
  }
  const key = (s: Snapshot) => [s.workspaceId, s.repoId, s.snapshotId, s.userId]
  const where = 'workspace_id=$1 AND repo_id=$2 AND snapshot_id=$3'
  const identity = (s: Snapshot) => [s.workspaceId, s.repoId, s.snapshotId]
  const refs = 'id,kind,body,version,path,file_id AS "fileId",line,material_id AS "materialId"'
  async function lock(c: PoolClient, s: Snapshot) {
    await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', ['knowledge:' + s.snapshotId])
  }
  async function state(c: PoolClient, s: Snapshot) {
    await lock(c, s)
    const decisions = await c.query<Pair>(
      `SELECT first_id AS "first",second_id AS "second",first_version AS "firstVersion",second_version AS "secondVersion",outcome,note,pair,actor_id AS "actorId",created_at AS "createdAt",id FROM knowledge_decisions WHERE ${where} ORDER BY created_at DESC`,
      identity(s),
    )
    const { rows } = await c.query<Rule>(
      `SELECT ${refs} FROM project_knowledge WHERE ${where} AND active`,
      identity(s),
    )
    const pending = conflicts(rows, decisions.rows)
    const blocked = new Set(pending.flatMap((p) => [p.first, p.second]))
    return { pending, blocked, decisions: decisions.rows, rows }
  }
  async function ranked(c: PoolClient, s: Snapshot, q: string, file?: string) {
    const { rows, blocked } = await state(c, s)
    const allowed = rows.filter((r) => !blocked.has(r.id))
    const ids = [...new Set(allowed.map((k) => k.fileId).filter(Boolean))]
    const symbols = new Map<string, string[]>()
    if (ids.length) {
      const files = await c.query<{ id: string; names: string[] }>(
        `SELECT f.file_id AS id,ARRAY(SELECT sym->>'name' FROM jsonb_array_elements(a.symbols) sym WHERE sym->>'kind' NOT IN ('call','import','typeImport','package') LIMIT 256) AS names
 FROM snapshot_files f JOIN code_artifacts a ON (a.workspace_id,a.repo_id,a.id)=(f.workspace_id,f.repo_id,f.artifact_id)
 WHERE f.workspace_id=$1 AND f.repo_id=$2 AND f.snapshot_id=$3 AND f.file_id=ANY($4::uuid[])`,
        [...identity(s), ids],
      )
      for (const row of files.rows) symbols.set(row.id, row.names)
    }
    const corrections = await c.query<{ id: string }>(
      `SELECT entry_id id FROM knowledge_inbox WHERE ${where} AND status='answered' AND question LIKE '维护者反馈，是否采纳为项目知识？%' AND entry_id IS NOT NULL`,
      identity(s),
    )
    const corrected = new Set(corrections.rows.map((r) => r.id))
    return rankKnowledge(
      allowed.map((r) => ({
        ...r,
        corrected: corrected.has(r.id),
        symbols: r.fileId ? symbols.get(r.fileId) : undefined,
      })),
      q,
      file,
    )
  }
  async function current(c: PoolClient, s: Snapshot, ctx?: InvestigationContext | null) {
    if (!ctx?.knowledge?.length) return
    const { rows, blocked } = await state(c, s)
    if (
      ctx.knowledge.some(
        (k) =>
          blocked.has(k.id) ||
          !rows.some((r) => r.id === k.id && r.version === k.version && r.body === k.body),
      )
    )
      throw new Fail(409, 'VERSION_MISMATCH')
  }
  return {
    ...policy({ tx, guard, log, Fail }),
    ...robots({ tx, guard, log, Fail }),
    ...intake({ tx, scope, model, lock, log, Fail }),
    async searchKnowledge(s: Snapshot, query: string) {
      return tx(async (c) => {
        await scope(c, s)
        const hits = await ranked(c, s, query)
        return { items: hits.slice(0, 50), total: hits.length }
      })
    },
    async library(s: Snapshot) {
      return tx(async (c) => {
        await scope(c, s)
        const { pending, decisions } = await state(c, s)
        const entries = await c.query(
          `SELECT ${refs},active,origin,review_reason AS reason,editor,updated_at AS "updatedAt",history FROM project_knowledge WHERE ${where} ORDER BY updated_at DESC,id`,
          identity(s),
        )
        const questions = await c.query(
          `SELECT i.id,i.question,i.status,i.path,i.file_id AS "fileId",i.line,i.entry_id AS "entryId",q.analysis_id AS "analysisId" FROM knowledge_inbox i JOIN code_questions q ON i.report_id=q.id WHERE i.workspace_id=$1 AND i.repo_id=$2 AND i.snapshot_id=$3 AND i.actor_id=$4 ORDER BY i.created_at DESC,i.id`,
          key(s),
        )
        return { entries: entries.rows, questions: questions.rows, conflicts: pending, decisions }
      })
    },
    async maintain(s: Snapshot, d: Change) {
      try {
        return await tx(async (c) => {
          await scope(c, s)
          const values = key(s)
          await lock(c, s)
          if (d.action === 'resolve') {
            const { pending, rows } = await state(c, s)
            const match = pending.find(
              (p) =>
                p.first === d.first &&
                p.second === d.second &&
                p.firstVersion === d.firstVersion &&
                p.secondVersion === d.secondVersion,
            )
            if (!match) throw new Fail(409, 'VERSION_MISMATCH')
            const pair = [d.first, d.second].map((id) => rows.find((r) => r.id === id))
            const {
              rows: [decision],
            } = await c.query<{ id: string }>(
              `INSERT INTO knowledge_decisions(workspace_id,repo_id,snapshot_id,actor_id,first_id,first_version,second_id,second_version,outcome,note,pair) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
              [
                ...values,
                d.first,
                d.firstVersion,
                d.second,
                d.secondVersion,
                d.outcome,
                d.note,
                JSON.stringify(pair),
              ],
            )
            if (!decision) throw new Fail(409, 'VERSION_MISMATCH')
            const retire =
              d.outcome === 'both'
                ? []
                : d.outcome === 'first'
                  ? [d.second]
                  : d.outcome === 'second'
                    ? [d.first]
                    : [d.first, d.second]
            if (retire.length) {
              const changed = await c.query(
                `UPDATE project_knowledge SET active=false,history=history||jsonb_build_object('version',version,'body',body,'editor',editor,'updatedAt',updated_at),version=version+1,editor=$4,updated_at=now() WHERE ${where} AND id=ANY($5::uuid[]) AND active`,
                [...values, retire],
              )
              if (changed.rowCount !== retire.length) throw new Fail(409, 'VERSION_MISMATCH')
            }
            await log(c, s, 'knowledge.resolve.' + d.outcome, decision.id)
            return decision
          }
          if ((d.action === 'edit' || d.action === 'retire') && (await state(c, s)).blocked.has(d.id))
            throw new Fail(409, 'VERSION_MISMATCH')
          if (d.action === 'dismiss') {
            const r = await c.query(
              `UPDATE knowledge_inbox SET status='dismissed' WHERE ${where} AND actor_id=$4 AND id=$5 AND status='pending'`,
              [...values, d.id],
            )
            if (!r.rowCount) throw new Fail(409, 'VERSION_MISMATCH')
            await log(c, s, 'knowledge.dismiss', d.id)
            return { id: d.id }
          }
          if (d.action === 'confirm' || d.action === 'review') {
            let path: string | null = null
            const doc = d.action === 'confirm' ? d.material : undefined
            if (doc) {
              if (d.source || d.action !== 'confirm' || d.questionId) throw new Fail(422, 'NO_EVIDENCE')
              const row = (
                await c.query<{ name: string }>(
                  `SELECT name FROM knowledge_materials WHERE ${where} AND id=$4 AND $5<=cardinality(string_to_array(content,chr(10)))`,
                  [...identity(s), doc.id, doc.line],
                )
              ).rows[0]
              if (!row) throw new Fail(422, 'NO_EVIDENCE')
              path = '资料/' + row.name
            }
            if (d.source) {
              const f = await c.query<{ path: string }>(
                `SELECT f.path FROM snapshot_files f JOIN code_artifacts a ON a.workspace_id=f.workspace_id AND a.repo_id=f.repo_id AND a.id=f.artifact_id
 WHERE f.workspace_id=$1 AND f.repo_id=$2 AND f.snapshot_id=$3 AND f.file_id=$4 AND length(a.content)>0 AND $5<=cardinality(string_to_array(regexp_replace(a.content,chr(10)||'$',''),chr(10)))`,
                [...identity(s), d.source.fileId, d.source.line],
              )
              if (!f.rows[0]) throw new Fail(422, 'NO_EVIDENCE')
              path = f.rows[0].path
            }
            if (d.action === 'review') {
              const result = await c.query(
                `UPDATE project_knowledge SET material_id=NULL,review_reason=NULL,active=true,history=history||jsonb_build_object('version',version,'body',body,'editor',editor,'updatedAt',updated_at),version=version+1,editor=$4,updated_at=now(),body=$7,file_id=$8,path=$9,line=$10 WHERE ${where} AND id=$5 AND version=$6 AND review_reason IS NOT NULL`,
                [...values, d.id, d.version, d.body, d.source?.fileId, path, d.source?.line],
              )
              if (!result.rowCount) throw new Fail(409, 'VERSION_MISMATCH')
              await log(c, s, 'knowledge.review', d.id)
              return { id: d.id }
            }
            const {
              rows: [entry],
            } = await c.query<{ id: string }>(
              `INSERT INTO project_knowledge(workspace_id,repo_id,snapshot_id,editor,kind,body,file_id,path,line,material_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
              [...values, d.kind, d.body, d.source?.fileId, path, doc?.line ?? d.source?.line, doc?.id],
            )
            if (!entry) throw new Fail(409, 'VERSION_MISMATCH')
            if (d.questionId) {
              const r = await c.query(
                `UPDATE knowledge_inbox SET status='answered',entry_id=$6 WHERE ${where} AND actor_id=$4 AND id=$5 AND status='pending'`,
                [...values, d.questionId, entry.id],
              )
              if (!r.rowCount) throw new Fail(409, 'VERSION_MISMATCH')
            }
            await log(c, s, 'knowledge.confirm', entry.id)
            return entry
          }
          const r = await c.query(
            `UPDATE project_knowledge SET history=history||jsonb_build_object('version',version,'body',body,'editor',editor,'updatedAt',updated_at),body=coalesce($7,body),active=$8,review_reason=NULL,version=version+1,editor=$4,updated_at=now() WHERE ${where} AND id=$5 AND version=$6 AND (active OR (NOT $8 AND review_reason IS NOT NULL))`,
            [...values, d.id, d.version, d.action === 'edit' ? d.body : null, d.action === 'edit'],
          )
          if (!r.rowCount) throw new Fail(409, 'VERSION_MISMATCH')
          await log(c, s, 'knowledge.' + d.action, d.id)
          return { id: d.id }
        })
      } catch (e) {
        if (e instanceof Error && 'code' in e && e.code === '23505') throw new Fail(409, 'VERSION_MISMATCH')
        throw e
      }
    },
    async models(s: Member) {
      return tx(async (c) => {
        await guard(c, s)
        return (
          await c.query(
            `SELECT ${fields},(SELECT k.name FROM ai_credentials k WHERE k.workspace_id=m.workspace_id AND k.id=m.credential_id) AS "credentialName",coalesce((SELECT k.enabled FROM ai_credentials k WHERE k.workspace_id=m.workspace_id AND k.id=m.credential_id),true) AS "credentialEnabled",
 (SELECT count(*)::int FROM ai_attempts a WHERE a.workspace_id=m.workspace_id AND a.model_id=m.id AND a.sent_at IS NOT NULL) AS calls,
 (SELECT coalesce(sum(coalesce(a.input_tokens,0)::bigint+coalesce(a.output_tokens,0)),0)::text FROM ai_attempts a WHERE a.workspace_id=m.workspace_id AND a.model_id=m.id) AS tokens,
 (SELECT count(*)::int FROM ai_attempts a WHERE a.workspace_id=m.workspace_id AND a.model_id=m.id AND a.status='unknown') AS unresolved
 FROM ai_models m WHERE workspace_id=$1 AND deleted_at IS NULL ORDER BY created_at DESC`,
            [s.workspaceId],
          )
        ).rows
      })
    },
    async add(s: Member, value: AIModel) {
      return tx(async (c) => {
        await guard(c, s)
        await policyLock(c, s.workspaceId)
        let credential = value.credentialId ?? null
        if (value.secret) {
          credential = value.id
          await c.query(
            'INSERT INTO ai_credentials(workspace_id,id,name,endpoint,secret) VALUES($1,$2,$3,$4,$5)',
            [s.workspaceId, credential, '专用凭证 ' + credential, value.endpoint, value.secret],
          )
        } else if (
          credential &&
          !(
            await c.query(
              'SELECT 1 FROM ai_credentials WHERE workspace_id=$1 AND id=$2 AND endpoint=$3 AND enabled',
              [s.workspaceId, credential, value.endpoint],
            )
          ).rowCount
        )
          throw new Fail(409, 'CREDENTIAL_CHANGED')
        const {
          rows: [r],
        } = await c.query(
          `INSERT INTO ai_models(workspace_id,id,endpoint,model,credential_id,input,output,budget)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT DO NOTHING RETURNING ${fields}`,
          [
            s.workspaceId,
            value.id,
            value.endpoint,
            value.model,
            credential,
            value.input,
            value.output,
            value.budget,
          ],
        )
        if (!r) throw new Fail(409, 'MODEL_EXISTS')
        await log(c, s, 'ai.model.add', r.id)
        return r
      })
    },
    async adjust(s: Member, id: string, budget: number, previous: number) {
      await tx(async (c) => {
        await guard(c, s)
        const row = await c.query(
          'UPDATE ai_models SET budget=$3 WHERE workspace_id=$1 AND id=$2 AND deleted_at IS NULL AND budget=$4 AND spent+held<=$3',
          [s.workspaceId, id, budget, previous],
        )
        if (!row.rowCount) throw new Fail(409, 'BUDGET_CHANGED')
        await log(c, s, 'ai.budget.adjust', id)
      })
    },
    async change(s: Member, id: string, enabled?: boolean) {
      await tx(async (c) => {
        await guard(c, s)
        const deleted = enabled === undefined
        const { rowCount } = await c.query(
          `UPDATE ai_models SET enabled=$3,secret=CASE WHEN $4 THEN NULL ELSE secret END,deleted_at=CASE WHEN $4 THEN now() ELSE NULL END
 WHERE workspace_id=$1 AND id=$2 AND deleted_at IS NULL`,
          [s.workspaceId, id, enabled ?? false, deleted],
        )
        if (!rowCount) throw new Fail(404, 'NOT_FOUND')
        await log(c, s, deleted ? 'ai.model.remove' : enabled ? 'ai.model.enable' : 'ai.model.disable', id)
      })
    },
    async investigations(s: Snapshot) {
      return tx(async (c) => {
        await scope(c, s)
        return (
          await c.query(
            `SELECT * FROM (SELECT DISTINCT ON (analysis_id) analysis_id AS id,question,phase,status,context->'issue' AS issue,created_at AS "createdAt"
        FROM code_questions WHERE workspace_id=$1 AND repo_id=$2 AND snapshot_id=$3 AND actor_id=$4 AND phase IS NOT NULL
        ORDER BY analysis_id,created_at DESC) latest ORDER BY "createdAt" DESC LIMIT 30`,
            key(s),
          )
        ).rows
      })
    },
    async investigation(s: Snapshot, id: string, exportVersion?: number) {
      return tx(async (c) => {
        await scope(c, s)
        const { rows: rounds } = await c.query(
          `SELECT ${details} FROM code_questions WHERE workspace_id=$1 AND repo_id=$2 AND snapshot_id=$3 AND actor_id=$4 AND analysis_id=$5 ORDER BY phase`,
          [...key(s), id],
        )
        if (!rounds.length) throw new Fail(404, 'NOT_FOUND')
        if (exportVersion !== undefined)
          await c.query('SELECT id FROM code_questions WHERE id=$1 FOR SHARE', [rounds.at(-1).id])
        const { rows: reviews } = await c.query(
          `SELECT version,actor_id AS "actorId",rating,note,created_at AS "createdAt" FROM analysis_reviews WHERE report_id=$1 ORDER BY version`,
          [rounds.at(-1).id],
        )
        const {
          rows: [snapshot],
        } = await c.query(
          'SELECT commit_oid FROM snapshots WHERE workspace_id=$1 AND repo_id=$2 AND id=$3',
          key(s).slice(0, 3),
        )
        if (exportVersion !== undefined) {
          if (!rounds.at(-1).result || exportVersion !== reviews.length + 1)
            throw new Fail(409, 'VERSION_MISMATCH')
          await log(c, s, 'analysis.export', id + '@' + exportVersion)
        }
        return { rounds, reviews, commit: snapshot.commit_oid }
      })
    },
    async review(
      s: Snapshot,
      id: string,
      data: { version: number; rating: string; note: string; propose?: boolean },
    ) {
      return tx(async (c) => {
        await scope(c, s)
        const {
          rows: [r],
        } = await c.query(
          `SELECT id,result FROM code_questions WHERE workspace_id=$1 AND repo_id=$2 AND snapshot_id=$3 AND actor_id=$4 AND analysis_id=$5 AND phase='report' AND status='done' FOR UPDATE`,
          [...key(s), id],
        )
        if (!r?.result) throw new Fail(404, 'NOT_FOUND')
        if (data.rating === 'confirmed' && (!r.result.support.length || r.result.level < 2))
          throw new Fail(409, 'NO_EVIDENCE')
        const {
          rows: [v],
        } = await c.query(
          'SELECT coalesce(max(version),1) AS version FROM analysis_reviews WHERE report_id=$1',
          [r.id],
        )
        if (v.version !== data.version) throw new Fail(409, 'VERSION_MISMATCH')
        await c.query(
          'INSERT INTO analysis_reviews(report_id,actor_id,rating,note,version) VALUES($1,$2,$3,$4,$5)',
          [r.id, s.userId, data.rating, data.note, data.version + 1],
        )
        if (data.propose) {
          const pending = await c.query(
            `INSERT INTO knowledge_inbox(workspace_id,repo_id,snapshot_id,actor_id,report_id,question,file_id,path,line)
 SELECT workspace_id,repo_id,snapshot_id,actor_id,id,$2,(e->>'fileId')::uuid,e->>'path',(e->>'line')::int FROM code_questions
 LEFT JOIN LATERAL (SELECT item AS e FROM jsonb_array_elements(evidence) item WHERE item->>'id'=citations->>0 LIMIT 1) src ON true
 WHERE id=$1 AND phase='report' ON CONFLICT DO NOTHING RETURNING id`,
            [r.id, '维护者反馈，是否采纳为项目知识？' + data.note],
          )
          if (pending.rowCount) await log(c, s, 'knowledge.propose', pending.rows[0].id)
        }
        await log(c, s, 'analysis.' + data.rating, id)
        return { version: data.version + 1 }
      })
    },

    async preview(
      s: Snapshot,
      input: {
        mode?: 'extract' | 'knowledge'
        bot?: Ref
        issue?: { number: number; updatedAt: string; grantId?: string }
        automatic?: boolean
        useKnowledge?: boolean
        modelId: string
        question: string
        line?: number
        fileId?: string
      },
      terms: string[],
      price: (
        m: AIModel,
        rows: Snippet[],
        rules: Rule[],
        reviewer?: InvestigationContext['reviewer'],
      ) => {
        estimate: number
        ceiling: number
        reserved: string
        evidence: Proof[]
        context?: InvestigationContext
      },
    ) {
      return tx(async (c) => {
        await scope(c, s)
        const rules =
          input.useKnowledge || input.mode === 'knowledge'
            ? (await ranked(c, s, input.question, input.fileId)).slice(0, 3)
            : []
        // 限定快照后选取当前行、精确符号和正文关键词，片段不可来自另一仓库。
        const { rows } = await c.query<Snippet>(
          `WITH source AS (
 SELECT f.path,f.file_id,f.blob_oid,a.content,a.symbols FROM snapshot_files f
 JOIN code_artifacts a ON a.workspace_id=f.workspace_id AND a.repo_id=f.repo_id AND a.id=f.artifact_id
 WHERE f.workspace_id=$1 AND f.repo_id=$2 AND f.snapshot_id=$3 AND a.content IS NOT NULL AND length(a.content)>0
 ), hits AS (
 SELECT file_id,$6::int AS n,1000 AS priority FROM source WHERE file_id=$5
 UNION ALL SELECT file_id,(sym->>'line')::int,200+CASE WHEN $7 AND sym->>'kind' IN ('function','method') THEN 100+CASE WHEN strpos($8,path)>0 THEN 100 ELSE 0 END ELSE 0 END FROM source CROSS JOIN LATERAL jsonb_array_elements(symbols) AS sym
 WHERE lower(sym->>'name')=ANY($4::text[]) AND sym->>'kind' NOT IN ('call','import','typeImport')
 UNION ALL SELECT file_id,l.n::int,10 FROM source CROSS JOIN LATERAL string_to_table(content,chr(10)) WITH ORDINALITY AS l(val,n)
 WHERE EXISTS(SELECT 1 FROM unnest($4::text[]) term WHERE strpos(lower(l.val),term)>0)
 ), best AS (SELECT DISTINCT ON(file_id) file_id,n,priority FROM hits ORDER BY file_id,priority DESC,n)
 SELECT s.path,s.file_id AS "fileId",s.blob_oid AS oid,coalesce(fn.lo,greatest(b.n-3,1)) AS line,coalesce(fn.hi,least(b.n+6,cardinality(a.lines))) AS "endLine",
 array_to_string(a.lines[coalesce(fn.lo,greatest(b.n-3,1)):coalesce(fn.hi,b.n+6)],chr(10)) AS excerpt FROM source s JOIN best b USING(file_id)
 CROSS JOIN LATERAL (SELECT string_to_array(regexp_replace(s.content,chr(10)||'$',''),chr(10)) AS lines) a
 LEFT JOIN LATERAL (
   SELECT (sym->>'line')::int lo,(sym->>'endLine')::int hi FROM jsonb_array_elements(s.symbols) sym
   WHERE $7 AND sym->>'kind' IN ('function','method')
   AND b.n BETWEEN (sym->>'line')::int AND (sym->>'endLine')::int
   AND (sym->>'endLine')::int<=cardinality(a.lines) AND (sym->>'endByte')::int-(sym->>'startByte')::int<=2600
   AND octet_length(array_to_string(a.lines[(sym->>'line')::int:(sym->>'endLine')::int],chr(10)))<=2600
   ORDER BY (sym->>'endLine')::int-(sym->>'line')::int LIMIT 1
 ) fn ON true
 WHERE b.n<=cardinality(a.lines) ORDER BY priority DESC,s.path LIMIT 3`,
          [
            s.workspaceId,
            s.repoId,
            s.snapshotId,
            terms,
            input.fileId ?? null,
            input.line ?? 1,
            'automatic' in input,
            input.question,
          ],
        )
        const usable = rows.filter((r) => r.excerpt.trim() && Buffer.byteLength(r.excerpt) <= 2600)
        if (
          (input.fileId && !usable.find((r) => r.fileId === input.fileId)) ||
          (!usable.length && !rules.length && !('automatic' in input))
        )
          throw new Fail(422, 'NO_EVIDENCE')
        const issue = input.issue ? await validateIssue(c, s, input.issue, Fail) : undefined
        const task = issue ? 'issue' : purpose('automatic' in input ? 'plan' : null, input.mode)
        const m = await model(c, s, input.modelId, task)
        if (input.bot)
          m.bot = await checkRobot(
            c,
            s,
            input.bot,
            task,
            m.id,
            m.endpoint,
            !!input.useKnowledge || input.mode === 'knowledge',
            !!input.automatic,
            Fail,
          )
        m.issueTask = !!issue
        const reviewer = issue ? await reviewRoute(c, s, m.id) : undefined
        const quote = price(m, usable, rules, reviewer)
        if (quote.context && issue) {
          quote.context.issue = issue
          quote.context.reviewer = reviewer
          quote.context.adaptive =
            !!input.automatic &&
            !Number(m.input) &&
            !Number(m.output) &&
            ['localhost', '127.0.0.1', '[::1]'].includes(new URL(m.endpoint).hostname)
        }
        const {
          rows: [r],
        } = await c.query(
          `INSERT INTO code_questions(workspace_id,repo_id,snapshot_id,actor_id,model_id,question,evidence,estimate,ceiling,reserved,analysis_id,phase,context,credential_version,bot)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,CASE WHEN $11::jsonb IS NULL OR $11::jsonb ? 'mode' THEN NULL ELSE gen_random_uuid() END,CASE WHEN $11::jsonb IS NULL OR $11::jsonb ? 'mode' THEN NULL ELSE 'plan' END,$11::jsonb,$12,$13) RETURNING ${details}`,
          [
            ...key(s),
            m.id,
            input.question,
            JSON.stringify(quote.evidence),
            quote.estimate,
            quote.ceiling,
            quote.reserved,
            quote.context ? JSON.stringify(quote.context) : null,
            m.credentialVersion,
            m.bot ? JSON.stringify(m.bot) : null,
          ],
        )
        return r
      })
    },
    async recent(s: Snapshot) {
      return tx(async (c) => {
        await scope(c, s)
        return (
          await c.query(
            `SELECT id,question,status FROM code_questions WHERE workspace_id=$1 AND repo_id=$2 AND snapshot_id=$3 AND actor_id=$4 AND batch_id IS NULL AND phase IS NULL AND status<>'preview' ORDER BY created_at DESC LIMIT 10`,
            key(s),
          )
        ).rows
      })
    },
    async configured() {
      return (
        (await pool.query('SELECT 1 FROM ai_models WHERE enabled AND deleted_at IS NULL LIMIT 1'))
          .rowCount === 1
      )
    },
    async answer(s: Snapshot, id: string) {
      return tx(async (c) => {
        await scope(c, s)
        const {
          rows: [r],
        } = await c.query(
          `SELECT ${details} FROM code_questions WHERE workspace_id=$1 AND repo_id=$2 AND snapshot_id=$3 AND actor_id=$4 AND id=$5 AND batch_id IS NULL AND phase IS NULL`,
          [...key(s), id],
        )
        if (!r) throw new Fail(404, 'NOT_FOUND')
        return r
      })
    },
    async approve(
      s: Snapshot,
      id: string,
      requestKey: string,
      allowed: (endpoint: string) => boolean,
      analysisId?: string,
    ) {
      return tx(async (c) => {
        await scope(c, s)
        const args = [...key(s), id]
        const {
          rows: [r],
        } = await c.query(
          `SELECT *,expires>now() AS valid FROM code_questions WHERE workspace_id=$1 AND repo_id=$2 AND snapshot_id=$3 AND actor_id=$4 AND id=$5 AND batch_id IS NULL FOR UPDATE`,
          args,
        )
        if (!r || (r.analysis_id ?? undefined) !== analysisId) throw new Fail(404, 'NOT_FOUND')
        if (r.request_key === requestKey) return
        if (r.status !== 'preview' || !r.valid) throw new Fail(409, 'ESTIMATE_STALE')
        await current(c, s, r.context)
        if (r.context?.issue) await validateIssue(c, s, r.context.issue, Fail)
        const review = r.phase === 'report' && r.context?.reviewer
        const task = review ? 'issue_review' : r.context?.issue ? 'issue' : purpose(r.phase, r.context?.mode)
        const m = await model(c, s, r.model_id, task, r.credential_version)
        const primary = review ? await verifyReview(c, s, r.context, m.id) : m.id
        if (r.bot)
          await checkRobot(
            c,
            s,
            r.bot,
            review ? 'issue' : task,
            primary,
            m.endpoint,
            !!r.context?.knowledge?.length,
            !!r.context?.automatic,
            Fail,
          )
        if (!allowed(m.endpoint)) throw new Fail(403, 'POLICY_DENIED')
        const hold = await c.query(
          'UPDATE ai_models SET held=held+$3 WHERE workspace_id=$1 AND id=$2 AND spent+held+$3<=budget',
          [s.workspaceId, m.id, r.reserved],
        )
        if (!hold.rowCount) throw new Fail(429, 'BUDGET_EXHAUSTED')
        await c.query(
          "INSERT INTO ai_attempts(id,workspace_id,model_id,held,status) VALUES($1,$2,$3,$4,'reserved')",
          [id, s.workspaceId, m.id, r.reserved],
        )
        await recordHold(c, s, id, task, false, Fail)
        if (r.bot) {
          await c.query('UPDATE ai_attempts SET bot_id=$2,bot_version=$3 WHERE id=$1', [
            id,
            r.bot.id,
            r.bot.version,
          ])
          await checkBotBudget(c, s.workspaceId, r.bot.id, Fail)
        }
        try {
          await c.query("UPDATE code_questions SET request_key=$2,status='queued' WHERE id=$1", [
            id,
            requestKey,
          ])
        } catch (e) {
          if (e instanceof Error && 'code' in e && e.code === '23505')
            throw new Fail(409, 'IDEMPOTENCY_CONFLICT')
          throw e
        }
        await log(c, s, 'ai.question.approve', id)
      })
    },
    async next() {
      return (
        await pool.query<{
          id: string
        }>(`WITH due AS (SELECT q.id FROM code_questions q WHERE q.status='queued' AND q.ready_at<=now() AND ${eligible} ORDER BY ready_at LIMIT 5 FOR UPDATE SKIP LOCKED)
 UPDATE code_questions q SET ready_at=now()+interval '30 seconds' FROM due WHERE due.id=q.id RETURNING q.id`)
      ).rows
    },
    async claim(id: string, keys: (workspaceId: string) => string[], approve: (r: Ready) => boolean) {
      return tx(async (c) => {
        const {
          rows: [q],
        } = await c.query(
          "SELECT workspace_id,repo_id,snapshot_id,actor_id,model_id,phase,analysis_id,context,batch_id,credential_version,bot FROM code_questions WHERE id=$1 AND status='queued'",
          [id],
        )
        if (!q) return
        if (q.batch_id) {
          await c.query('SELECT id FROM knowledge_batches WHERE id=$1 FOR UPDATE', [q.batch_id])
          if (
            !(
              await c.query(
                `SELECT 1 FROM code_questions q WHERE q.id=$1 AND q.status='queued' AND ${eligible}`,
                [id],
              )
            ).rowCount
          )
            return
        }
        const member = { workspaceId: q.workspace_id, userId: q.actor_id }
        const mount = await scope(c, {
          ...member,
          repoId: q.repo_id,
          snapshotId: q.snapshot_id,
          keys: keys(member.workspaceId),
        })
        await current(
          c,
          { ...member, repoId: q.repo_id, snapshotId: q.snapshot_id, keys: keys(member.workspaceId) },
          q.context,
        )
        const review = q.phase === 'report' && q.context?.reviewer
        const m = await model(
          c,
          { ...member, repoId: q.repo_id, snapshotId: q.snapshot_id, keys: keys(member.workspaceId) },
          q.model_id,
          review
            ? 'issue_review'
            : q.context?.issue
              ? 'issue'
              : purpose(q.phase, q.context?.mode, q.batch_id),
          q.credential_version,
        )
        if (q.context?.issue)
          await validateIssue(
            c,
            { ...member, repoId: q.repo_id, snapshotId: q.snapshot_id },
            q.context.issue,
            Fail,
          )
        const primary = review
          ? await verifyReview(
              c,
              { ...member, repoId: q.repo_id, snapshotId: q.snapshot_id, keys: keys(member.workspaceId) },
              q.context,
              m.id,
            )
          : m.id
        if (q.bot)
          m.bot = await checkRobot(
            c,
            { ...member, repoId: q.repo_id, snapshotId: q.snapshot_id, keys: keys(member.workspaceId) },
            q.bot,
            q.context?.issue ? 'issue' : purpose(q.phase, q.context?.mode, q.batch_id),
            primary,
            m.endpoint,
            !!q.context?.knowledge?.length,
            !!q.context?.automatic,
            Fail,
          )
        const {
          rows: [r],
        } = await c.query<{ question: string; evidence: Proof[] }>(
          `UPDATE code_questions SET status='sending',sent_at=now() WHERE id=$1 AND status='queued' AND expires>now() RETURNING question,evidence`,
          [id],
        )
        if (!r) return
        const ready: Ready = {
          ...m,
          ...r,
          id,
          issueTask: !!q.context?.issue,
          phase: q.phase,
          analysisId: q.analysis_id,
          context: q.context,
          scope: { ...member, repoId: q.repo_id, snapshotId: q.snapshot_id, keys: keys(member.workspaceId) },
          workspaceId: q.workspace_id,
          modelId: m.id,
          mount,
        }
        if (!approve(ready)) throw new Fail(403, 'POLICY_DENIED')
        const a = await c.query(
          "UPDATE ai_attempts SET status='sending',sent_at=now() WHERE id=$1 AND status='reserved'",
          [id],
        )
        if (!a.rowCount) throw new Fail(409, 'INVALID_STATE')
        return ready
      })
    },
    async finish(id: string, result: Finish, phase: 'reserved' | 'sending') {
      await tx(async (c) => {
        const {
          rows: [a],
        } = await c.query(
          `UPDATE ai_attempts SET status=$2,cost=$3,input_tokens=$4,output_tokens=$5,failure=$7,finished_at=now() WHERE id=$1 AND status=$6 RETURNING *`,
          [
            id,
            result.cost === null ? 'unknown' : phase === 'reserved' ? 'released' : 'settled',
            result.cost,
            result.input,
            result.output,
            phase,
            result.failure ?? null,
          ],
        )
        if (!a) return
        if (result.cost !== null)
          await c.query('UPDATE ai_models SET held=held-$3,spent=spent+$4 WHERE workspace_id=$1 AND id=$2', [
            a.workspace_id,
            a.model_id,
            a.held,
            result.cost,
          ])
        const ok =
          result.answer &&
          (
            await c.query(
              `SELECT 1 FROM code_questions q JOIN repositories r ON q.workspace_id=r.workspace_id AND q.repo_id=r.id
 JOIN members m ON m.workspace_id=q.workspace_id AND m.user_id=q.actor_id JOIN users u ON u.id=m.user_id
 WHERE q.id=$1 AND r.status='active' AND m.revoked_at IS NULL AND m.role IN ('owner','admin') AND u.disabled_at IS NULL`,
              [id],
            )
          ).rowCount
        await c.query(
          `UPDATE code_questions SET status=$2,cost=$3,input_tokens=$4,output_tokens=$5,answer=$6,citations=$7,failure=$8,result=$9 WHERE id=$1`,
          [
            id,
            ok ? 'done' : result.cost === null ? 'unknown' : 'failed',
            result.cost,
            result.input,
            result.output,
            ok ? result.answer : null,
            JSON.stringify(ok ? (result.citations ?? []) : []),
            ok ? null : (result.failure ?? 'POLICY_DENIED'),
            ok && result.result ? JSON.stringify(result.result) : null,
          ],
        )
        if (ok && result.result) {
          await c.query(
            `INSERT INTO issue_cases(workspace_id,repo_id,number,actor_id,snapshot_id,issue_digest,analysis_id,kind,priority,labels,reply)
 SELECT workspace_id,repo_id,(context->'issue'->>'number')::int,actor_id,snapshot_id,context->'issue'->>'digest',analysis_id,result->'triage'->>'kind',result->'triage'->>'priority',result->'triage'->'labels',result->'triage'->>'reply'
 FROM code_questions WHERE id=$1 AND phase='report' AND context ? 'issue' AND result ? 'triage' ON CONFLICT DO NOTHING`,
            [id],
          )
        }
        if (ok && result.questions?.length) {
          for (const question of new Set(result.questions)) {
            await c.query(
              `INSERT INTO knowledge_inbox(workspace_id,repo_id,snapshot_id,actor_id,report_id,question,file_id,path,line)
 SELECT workspace_id,repo_id,snapshot_id,actor_id,id,$2,(e->>'fileId')::uuid,e->>'path',(e->>'line')::int FROM code_questions
 LEFT JOIN LATERAL (SELECT item AS e FROM jsonb_array_elements(evidence) item WHERE item->>'id'=citations->>0 LIMIT 1) src ON true
 WHERE id=$1 AND phase='report' ON CONFLICT DO NOTHING`,
              [id, question.trim().slice(0, 420)],
            )
          }
        }
        if (ok && result.next) {
          const n = result.next
          const reviewer = n.refine ? undefined : n.context.reviewer
          await c.query(
            `INSERT INTO code_questions(id,workspace_id,repo_id,snapshot_id,actor_id,model_id,question,evidence,estimate,ceiling,reserved,analysis_id,phase,context,credential_version,bot)
          SELECT $2,workspace_id,repo_id,snapshot_id,actor_id,coalesce($8::uuid,model_id),question,$3,$4,$5,$6,analysis_id,$9,$7,coalesce($10::int,credential_version),bot FROM code_questions WHERE id=$1 AND (phase='plan' OR (phase='refine' AND $9='report'))`,
            [
              id,
              n.id,
              JSON.stringify(n.evidence),
              n.estimate,
              n.ceiling,
              n.reserved,
              JSON.stringify(n.context),
              reviewer?.id,
              n.refine ? 'refine' : 'report',
              reviewer?.credentialVersion,
            ],
          )
        }
      })
    },
    async expired() {
      await pool.query("DELETE FROM knowledge_batches WHERE status='preview' AND expires<now()")
      await pool.query(
        "UPDATE code_questions SET status='failed',failure='EXPIRED' WHERE phase IN ('refine','report') AND status='preview' AND expires<now()",
      )
      await pool.query(
        "DELETE FROM code_questions WHERE batch_id IS NULL AND status='preview' AND expires<now() AND (phase IS NULL OR phase='plan')",
      )
      return (
        await pool.query<{
          id: string
          status: 'reserved' | 'sending'
        }>(`SELECT a.id,a.status FROM ai_attempts a LEFT JOIN code_questions q ON q.id=a.id LEFT JOIN pull_reviews p ON p.id=a.id
 WHERE p.id IS NULL AND ((a.status='reserved' AND (q.id IS NULL OR q.expires<=now())) OR (a.status='sending' AND a.sent_at<now()-interval '3 minutes')) LIMIT 100`)
      ).rows
    },
  }
}
