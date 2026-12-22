import type { Pool, PoolClient } from 'pg'
import { fingerprint } from './issues'
import { checkBinding, policyLock, recordAttemptHold } from './policy'

type Member = { workspaceId: string; userId: string }
export type PrScope = Member & { repoId: string; keys: string[] }
type Fail = new (status: number, code: string) => Error
type Rate = { input: string; output: string }
export type PrLinkRecord = { issueNumber: number; relation: 'fixes' | 'refs'; source: 'title' | 'body' }
export type PrFileRecord = {
  path: string
  previousPath: string | null
  status: string
  additions: number
  deletions: number
  changes: number
  patch: string | null
  truncated: boolean
}
export type PrBaseFileRecord = { path: string; kind: 'base' | 'test' | 'caller'; content: string }
export type PrEvidenceRecord = {
  id: string
  kind: 'diff' | 'base' | 'test' | 'caller'
  path: string
  excerpt: string
}
export type PrPromptContextRecord = {
  focus: string
  snapshot: { id: string; commit: string }
  pull: {
    number: number
    title: string
    body: string
    state: string
    merged: boolean
    draft: boolean
    author: string | null
    baseRef: string
    headRef: string
    baseSha: string
    headSha: string
    mergeBaseSha: string
  }
  issue: { number: number; title: string; body: string; state: string; updatedAt: string } | null
  links: PrLinkRecord[]
  changedFiles: {
    path: string
    status: string
    additions: number
    deletions: number
    previousPath?: string
    truncated: boolean
  }[]
  totalFiles: number
  filesTruncated: boolean
}
export type PrReviewDataRecord = {
  snapshot: { id: string; commit: string }
  pull: {
    number: number
    title: string
    body: string
    state: string
    merged: boolean
    draft: boolean
    author: string | null
    baseRef: string
    headRef: string
    baseSha: string
    headSha: string
    mergeBaseSha: string
  }
  issue: { number: number; title: string; body: string; state: string; updatedAt: string } | null
  links: PrLinkRecord[]
  files: PrFileRecord[]
  totalFiles: number
  filesTruncated: boolean
  baseFiles: PrBaseFileRecord[]
  focus: string
}
export type PrQuote = {
  context: PrPromptContextRecord
  evidence: PrEvidenceRecord[]
  estimate: number
  ceiling: number
  reserved: string
}
export type PrReviewStatus = 'preview' | 'queued' | 'sending' | 'done' | 'failed' | 'unknown'
export type PrReviewView = {
  id: string
  pullNumber: number
  version: number | null
  status: PrReviewStatus
  modelId: string
  model: string
  endpoint: string
  headSha: string
  baseSha: string
  mergeBaseSha: string
  snapshotCommit: string
  issueNumber: number | null
  issueUpdatedAt: string | null
  focus: string
  estimate: number
  ceiling: number
  reserved: string
  inputTokens: number | null
  outputTokens: number | null
  cost: string | null
  failure: string | null
  expires: string
  createdAt: string
  finishedAt: string | null
  stale: boolean
  staleReasons: string[]
  report: object | null
}
export type PrClaim = Rate & {
  id: string
  workspaceId: string
  modelId: string
  model: string
  endpoint: string
  secret: string | null
  credentialId: string | null
  credentialVersion: number
  context: PrPromptContextRecord
  evidence: PrEvidenceRecord[]
  files: PrFileRecord[]
  totalFiles: number
  filesTruncated: boolean
  scope: Member & { repoId: string }
}
type PullRow = {
  number: number
  title: string
  body: string
  state: string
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
  updatedAt: Date
  fetchedAt: Date
}
type IssueRow = { number: number; title: string; body: string; state: string; updatedAt: Date }
type ModelRow = {
  id: string
  endpoint: string
  model: string
  secret: string | null
  input: string
  output: string
  budget: string
  enabled: boolean
  credentialId: string | null
  credentialVersion: number
}
type ReviewRow = {
  id: string
  pullNumber: number
  version: number | null
  status: string
  modelId: string
  model: string
  endpoint: string
  headSha: string
  baseSha: string
  mergeBaseSha: string
  snapshotId: string
  snapshotCommit: string
  issueNumber: number | null
  issueDigest: string | null
  issueUpdatedAt: Date | null
  focus: string
  credentialVersion: number
  estimate: number
  ceiling: number
  reserved: string
  inputTokens: number | null
  outputTokens: number | null
  cost: string | null
  failure: string | null
  expires: Date
  createdAt: Date
  finishedAt: Date | null
  report: unknown
  requestKey: string | null
}
const pullColumns = `number,title,body,state,merged,draft,author,base_ref AS "baseRef",head_ref AS "headRef",base_sha AS "baseSha",head_sha AS "headSha",merge_base_sha AS "mergeBaseSha",compare_error AS "compareError",files_truncated AS "filesTruncated",total_files AS "totalFiles",updated_at AS "updatedAt",fetched_at AS "fetchedAt"`
const reviewColumns = `r.id,r.pull_number AS "pullNumber",r.version,r.status,r.model_id AS "modelId",m.model,m.endpoint,r.head_sha AS "headSha",r.base_sha AS "baseSha",r.merge_base_sha AS "mergeBaseSha",r.snapshot_id AS "snapshotId",r.snapshot_commit AS "snapshotCommit",r.issue_number AS "issueNumber",r.issue_digest AS "issueDigest",r.issue_updated_at AS "issueUpdatedAt",r.focus,r.credential_version AS "credentialVersion",r.estimate,r.ceiling,r.reserved::text AS reserved,r.input_tokens AS "inputTokens",r.output_tokens AS "outputTokens",r.cost::text AS cost,r.failure,r.expires,r.created_at AS "createdAt",r.finished_at AS "finishedAt",r.report,r.request_key AS "requestKey"`
const reviewFrom = `pull_reviews r JOIN ai_models m ON m.workspace_id=r.workspace_id AND m.id=r.model_id`
const testPathsPattern =
  '(^|/)(__tests__|tests?|specs?)(/|$)|[._-](test|spec)\\.[^/]+$|_test\\.[^/]+$|Test\\.(java|kt)$'
function statusOf(value: string): PrReviewStatus {
  switch (value) {
    case 'preview':
    case 'queued':
    case 'sending':
    case 'done':
    case 'failed':
    case 'unknown':
      return value
    default:
      return 'unknown'
  }
}
function reportOf(value: unknown): object | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : null
}
function relationOf(value: string): 'fixes' | 'refs' {
  return value === 'fixes' ? 'fixes' : 'refs'
}
function sourceOf(value: string): 'title' | 'body' {
  return value === 'title' ? 'title' : 'body'
}
function stemOf(path: string) {
  const base = path.split('/').pop() ?? ''
  const cut = base.indexOf('.')
  return (cut > 0 ? base.slice(0, cut) : base).toLowerCase()
}
function symbolNames(value: unknown) {
  if (!Array.isArray(value)) return []
  const names: string[] = []
  for (const item of value) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const record = Object.fromEntries(Object.entries(item))
    const name = typeof record.name === 'string' ? record.name : ''
    const kind = typeof record.kind === 'string' ? record.kind : ''
    if (
      name.length >= 3 &&
      name.length <= 64 &&
      !['call', 'import', 'typeImport', 'package'].includes(kind) &&
      !names.includes(name)
    )
      names.push(name)
    if (names.length >= 4) break
  }
  return names
}
export function pullReviewStore(pool: Pool, Fail: Fail) {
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
  async function authorize(c: PoolClient, s: PrScope) {
    if (
      !(
        await c.query(
          `SELECT 1 FROM repositories r JOIN members m ON m.workspace_id=r.workspace_id JOIN users u ON u.id=m.user_id
 WHERE r.workspace_id=$1 AND r.id=$2 AND r.mount_key=ANY($3::text[]) AND r.status='active'
 AND m.user_id=$4 AND m.revoked_at IS NULL AND m.role IN ('owner','admin') AND u.disabled_at IS NULL FOR SHARE OF r`,
          [s.workspaceId, s.repoId, s.keys, s.userId],
        )
      ).rowCount
    )
      throw new Fail(403, 'FORBIDDEN')
  }
  async function log(c: PoolClient, s: Member, op: string, id: string) {
    await c.query(
      "INSERT INTO audit_events(workspace_id,actor_id,operation,target_ref,outcome) VALUES($1,$2,$3,$4,'success')",
      [s.workspaceId, s.userId, op, id],
    )
  }
  async function loadPull(c: PoolClient, s: { workspaceId: string; repoId: string }, number: number, lock = false) {
    const row = (
      await c.query<PullRow>(
        `SELECT ${pullColumns} FROM github_pulls WHERE workspace_id=$1 AND repo_id=$2 AND number=$3 ${lock ? 'FOR SHARE' : ''}`,
        [s.workspaceId, s.repoId, number],
      )
    ).rows[0]
    if (!row) throw new Fail(404, 'NOT_FOUND')
    return row
  }
  async function loadLinks(c: PoolClient, s: { workspaceId: string; repoId: string }, number: number) {
    return (
      await c.query<{ issueNumber: number; relation: string; source: string }>(
        `SELECT issue_number AS "issueNumber",relation,source FROM github_pull_links WHERE workspace_id=$1 AND repo_id=$2 AND pull_number=$3 ORDER BY (relation='fixes') DESC,issue_number`,
        [s.workspaceId, s.repoId, number],
      )
    ).rows.map((r) => ({ issueNumber: r.issueNumber, relation: relationOf(r.relation), source: sourceOf(r.source) }))
  }
  async function loadFiles(c: PoolClient, s: { workspaceId: string; repoId: string }, number: number) {
    const rows = (
      await c.query<{
        path: string
        previousPath: string | null
        status: string
        additions: number
        deletions: number
        changes: number
        patch: string | null
        truncated: boolean
      }>(
        `SELECT path,previous_path AS "previousPath",status,additions,deletions,changes,patch,truncated FROM github_pull_files WHERE workspace_id=$1 AND repo_id=$2 AND pull_number=$3 ORDER BY changes DESC,path`,
        [s.workspaceId, s.repoId, number],
      )
    ).rows
    return rows
  }
  async function currentSnapshot(
    c: PoolClient,
    s: { workspaceId: string; repoId: string; keys: string[] },
  ) {
    const row = (
      await c.query<{ id: string; commit: string }>(
        `SELECT sn.id,sn.commit_oid AS commit FROM repositories r JOIN snapshots sn ON sn.workspace_id=r.workspace_id AND sn.repo_id=r.id AND sn.id=r.current_snapshot_id
 WHERE r.workspace_id=$1 AND r.id=$2 AND r.status='active' AND r.mount_key=ANY($3::text[]) AND sn.index_version<>'manifest' FOR SHARE OF sn`,
        [s.workspaceId, s.repoId, s.keys],
      )
    ).rows[0]
    if (!row) throw new Fail(409, 'INDEX_REQUIRED')
    return row
  }
  async function modelFor(
    c: PoolClient,
    s: { workspaceId: string; repoId: string },
    id: string,
    expected?: number,
  ) {
    await policyLock(c, s.workspaceId)
    await checkBinding(
      c,
      { ...s, snapshotId: '', userId: '', keys: [] },
      'pr',
      id,
      Fail,
    )
    const row = (
      await c.query<ModelRow>(
        `SELECT m.id,m.endpoint,m.model,k.secret,m.input::text,m.output::text,m.budget::text,m.enabled,m.credential_id AS "credentialId",coalesce(k.version,1) AS "credentialVersion"
 FROM ai_models m LEFT JOIN ai_credentials k ON k.workspace_id=m.workspace_id AND k.id=m.credential_id
 WHERE m.workspace_id=$1 AND m.id=$2 AND m.deleted_at IS NULL AND (m.credential_id IS NULL OR k.enabled) FOR UPDATE OF m`,
        [s.workspaceId, id],
      )
    ).rows[0]
    if (!row || !row.enabled) throw new Fail(409, 'MODEL_DISABLED')
    if (expected !== undefined && expected !== row.credentialVersion)
      throw new Fail(409, 'CREDENTIAL_CHANGED')
    return row
  }
  async function resolveIssue(
    c: PoolClient,
    s: { workspaceId: string; repoId: string },
    pullNumber: number,
    links: PrLinkRecord[],
    requested?: number,
  ) {
    let issueNumber: number | null
    if (requested !== undefined) {
      if (!links.some((l) => l.issueNumber === requested)) throw new Fail(422, 'ISSUE_NOT_LINKED')
      issueNumber = requested
    } else issueNumber = links[0]?.issueNumber ?? null
    if (issueNumber === null) return null
    const row = (
      await c.query<IssueRow>(
        `SELECT number,title,body,state,updated_at AS "updatedAt" FROM github_issues WHERE workspace_id=$1 AND repo_id=$2 AND number=$3 FOR SHARE`,
        [s.workspaceId, s.repoId, issueNumber],
      )
    ).rows[0]
    if (!row) throw new Fail(409, 'ISSUE_SYNC_REQUIRED')
    if (row.state !== 'open') throw new Fail(409, 'ISSUE_STALE')
    return {
      number: row.number,
      title: row.title,
      body: row.body,
      state: row.state,
      updatedAt: row.updatedAt.toISOString(),
      digest: fingerprint(row),
    }
  }
  async function baseEvidence(
    c: PoolClient,
    s: { workspaceId: string; repoId: string },
    snapshotId: string,
    files: PrFileRecord[],
  ) {
    const out: PrBaseFileRecord[] = []
    const changedPaths = files.map((f) => f.path)
    const tops = files.filter((f) => f.status !== 'removed').slice(0, 4)
    const baseRows =
      tops.length === 0
        ? []
        : (
            await c.query<{ path: string; content: string; symbols: unknown }>(
              `SELECT f.path,substring(a.content for 12000) AS content,a.symbols
 FROM snapshot_files f JOIN code_artifacts a ON a.workspace_id=f.workspace_id AND a.repo_id=f.repo_id AND a.id=f.artifact_id
 WHERE f.workspace_id=$1 AND f.repo_id=$2 AND f.snapshot_id=$3 AND f.path=ANY($4::text[]) AND a.content IS NOT NULL`,
              [s.workspaceId, s.repoId, snapshotId, tops.map((f) => f.path)],
            )
          ).rows
    const ordered = tops
      .map((f) => baseRows.find((r) => r.path === f.path))
      .filter((r): r is { path: string; content: string; symbols: unknown } => !!r)
    for (const row of ordered.slice(0, 2)) {
      if (!row.content.trim()) continue
      out.push({ path: row.path, kind: 'base', content: row.content })
    }
    const stems = [...new Set(tops.map((f) => stemOf(f.path)).filter((st) => st.length >= 3))].slice(0, 4)
    if (stems.length) {
      const candidates = (
        await c.query<{ path: string }>(
          `SELECT f.path FROM snapshot_files f WHERE f.workspace_id=$1 AND f.repo_id=$2 AND f.snapshot_id=$3 AND f.path ~* $4
 ORDER BY length(f.path),f.path LIMIT 300`,
          [s.workspaceId, s.repoId, snapshotId, testPathsPattern],
        )
      ).rows
      const tests = candidates
        .filter((r) => {
          const name = (r.path.split('/').pop() ?? '').toLowerCase()
          return stems.some((st) => name.includes(st))
        })
        .slice(0, 2)
      if (tests.length) {
        const rows = (
          await c.query<{ path: string; content: string }>(
            `SELECT f.path,substring(a.content for 5000) AS content FROM snapshot_files f JOIN code_artifacts a ON a.workspace_id=f.workspace_id AND a.repo_id=f.repo_id AND a.id=f.artifact_id
 WHERE f.workspace_id=$1 AND f.repo_id=$2 AND f.snapshot_id=$3 AND f.path=ANY($4::text[]) AND a.content IS NOT NULL`,
            [s.workspaceId, s.repoId, snapshotId, tests.map((t) => t.path)],
          )
        ).rows
        for (const path of tests.map((t) => t.path)) {
          const row = rows.find((r) => r.path === path)
          if (row?.content.trim()) out.push({ path: row.path, kind: 'test', content: row.content })
        }
      }
    }
    const names = [...new Set(ordered.flatMap((r) => symbolNames(r.symbols)))].slice(0, 2)
    for (const name of names) {
      const row = (
        await c.query<{ path: string; content: string }>(
          `SELECT f.path,substring(a.content from greatest(position($5 in a.content)-240,1) for 720) AS content
 FROM snapshot_files f JOIN code_artifacts a ON a.workspace_id=f.workspace_id AND a.repo_id=f.repo_id AND a.id=f.artifact_id
 WHERE f.workspace_id=$1 AND f.repo_id=$2 AND f.snapshot_id=$3 AND a.content IS NOT NULL AND NOT (f.path=ANY($4::text[])) AND position($5 in a.content)>0
 ORDER BY (f.path ~* $6) ASC,length(f.path),f.path LIMIT 1`,
          [s.workspaceId, s.repoId, snapshotId, changedPaths, name, testPathsPattern],
        )
      ).rows[0]
      if (row?.content.trim() && !out.some((x) => x.path === row.path))
        out.push({ path: row.path, kind: 'caller', content: row.content })
    }
    return out
  }
  async function loadReviews(
    c: PoolClient,
    s: { workspaceId: string; repoId: string },
    pullNumber?: number,
    id?: string,
  ) {
    const args = [s.workspaceId, s.repoId]
    let where = 'r.workspace_id=$1 AND r.repo_id=$2'
    if (pullNumber !== undefined) {
      args.push(String(pullNumber))
      where += ' AND r.pull_number=$3'
    }
    if (id !== undefined) {
      args.push(id)
      where += ` AND r.id=$${args.length}`
    }
    return (
      await c.query<ReviewRow>(
        `SELECT ${reviewColumns} FROM ${reviewFrom} WHERE ${where} ORDER BY r.created_at DESC,r.id`,
        args,
      )
    ).rows
  }
  async function reviewInputs(
    c: PoolClient,
    s: { workspaceId: string; repoId: string },
    pullNumber: number,
  ) {
    const snapshot = (
      await c.query<{ id: string | null }>(
        'SELECT current_snapshot_id AS id FROM repositories WHERE workspace_id=$1 AND id=$2',
        [s.workspaceId, s.repoId],
      )
    ).rows[0]
    const links = await loadLinks(c, s, pullNumber)
    const issueNumbers = (await loadReviews(c, s, pullNumber))
      .map((r) => r.issueNumber)
      .filter((n): n is number => n !== null)
    const issues = new Map<number, string | null>()
    if (issueNumbers.length) {
      const rows = (
        await c.query<IssueRow>(
          `SELECT number,title,body,state,updated_at AS "updatedAt" FROM github_issues WHERE workspace_id=$1 AND repo_id=$2 AND number=ANY($3::integer[])`,
          [s.workspaceId, s.repoId, [...new Set(issueNumbers)]],
        )
      ).rows
      for (const row of rows) issues.set(row.number, row.state === 'open' ? fingerprint(row) : null)
    }
    return { snapshotNow: snapshot?.id ?? null, links, issues }
  }
  function staleFor(
    r: ReviewRow,
    pull: PullRow | null,
    inputs: {
      snapshotNow: string | null
      links: PrLinkRecord[]
      issues: Map<number, string | null>
    },
  ) {
    const reasons: string[] = []
    if (!pull) reasons.push('PR_REMOVED')
    else {
      if (pull.merged) reasons.push('PR_MERGED')
      else if (pull.state !== 'open') reasons.push('PR_CLOSED')
      if (pull.headSha !== r.headSha) reasons.push('HEAD_CHANGED')
      if (pull.baseSha !== r.baseSha) reasons.push('BASE_CHANGED')
      if ((pull.mergeBaseSha ?? '') !== r.mergeBaseSha) reasons.push('MERGE_BASE_CHANGED')
    }
    if (inputs.snapshotNow !== r.snapshotId) reasons.push('SNAPSHOT_CHANGED')
    if (r.issueNumber !== null) {
      if (!inputs.links.some((l) => l.issueNumber === r.issueNumber)) reasons.push('LINK_CHANGED')
      const digest = inputs.issues.get(r.issueNumber) ?? null
      if (!digest || digest !== r.issueDigest) reasons.push('ISSUE_CHANGED')
    }
    return reasons
  }
  function toView(r: ReviewRow, reasons: string[]): PrReviewView {
    return {
      id: r.id,
      pullNumber: r.pullNumber,
      version: r.version,
      status: statusOf(r.status),
      modelId: r.modelId,
      model: r.model,
      endpoint: r.endpoint,
      headSha: r.headSha,
      baseSha: r.baseSha,
      mergeBaseSha: r.mergeBaseSha,
      snapshotCommit: r.snapshotCommit,
      issueNumber: r.issueNumber,
      issueUpdatedAt: r.issueUpdatedAt ? r.issueUpdatedAt.toISOString() : null,
      focus: r.focus,
      estimate: r.estimate,
      ceiling: r.ceiling,
      reserved: String(r.reserved),
      inputTokens: r.inputTokens,
      outputTokens: r.outputTokens,
      cost: r.cost,
      failure: r.failure,
      expires: r.expires.toISOString(),
      createdAt: r.createdAt.toISOString(),
      finishedAt: r.finishedAt ? r.finishedAt.toISOString() : null,
      stale: reasons.length > 0,
      staleReasons: reasons,
      report: reportOf(r.report),
    }
  }
  function pullDto(p: PullRow, links: PrLinkRecord[]) {
    return {
      number: p.number,
      title: p.title,
      body: p.body,
      state: p.state === 'open' ? ('open' as const) : ('closed' as const),
      merged: p.merged,
      draft: p.draft,
      author: p.author,
      baseRef: p.baseRef,
      headRef: p.headRef,
      baseSha: p.baseSha,
      headSha: p.headSha,
      mergeBaseSha: p.mergeBaseSha,
      compareError: p.compareError,
      filesTruncated: p.filesTruncated,
      totalFiles: p.totalFiles,
      updatedAt: p.updatedAt.toISOString(),
      fetchedAt: p.fetchedAt.toISOString(),
      links,
    }
  }
  function latestOf(rows: { row: ReviewRow; view: PrReviewView }[]) {
    return (
      rows
        .filter((x) => x.row.version !== null)
        .sort((a, b) => (b.row.version ?? 0) - (a.row.version ?? 0))[0]?.view ?? null
    )
  }
  return {
    async list(s: PrScope) {
      return tx(async (c) => {
        await authorize(c, s)
        const pulls = (
          await c.query<PullRow>(
            `SELECT ${pullColumns} FROM github_pulls WHERE workspace_id=$1 AND repo_id=$2 ORDER BY updated_at DESC,number DESC LIMIT 100`,
            [s.workspaceId, s.repoId],
          )
        ).rows
        const numbers = pulls.map((p) => p.number)
        if (!numbers.length) {
          const snapshot = (
            await c.query<{ id: string | null }>(
              'SELECT current_snapshot_id AS id FROM repositories WHERE workspace_id=$1 AND id=$2',
              [s.workspaceId, s.repoId],
            )
          ).rows[0]
          return { items: [], snapshot: { id: snapshot?.id ?? null } }
        }
        const links = (
          await c.query<{ pullNumber: number; issueNumber: number; relation: string; source: string }>(
            `SELECT pull_number AS "pullNumber",issue_number AS "issueNumber",relation,source FROM github_pull_links WHERE workspace_id=$1 AND repo_id=$2 AND pull_number=ANY($3::integer[]) ORDER BY (relation='fixes') DESC,issue_number`,
            [s.workspaceId, s.repoId, numbers],
          )
        ).rows.map((r) => ({
          pullNumber: r.pullNumber,
          link: {
            issueNumber: r.issueNumber,
            relation: relationOf(r.relation),
            source: sourceOf(r.source),
          } satisfies PrLinkRecord,
        }))
        const reviewsBy = (
          await c.query<ReviewRow>(
            `SELECT ${reviewColumns} FROM ${reviewFrom} WHERE r.workspace_id=$1 AND r.repo_id=$2 AND r.pull_number=ANY($3::integer[]) ORDER BY r.created_at DESC,r.id`,
            [s.workspaceId, s.repoId, numbers],
          )
        ).rows.reduce<Map<number, ReviewRow[]>>((map, row) => {
          const list = map.get(row.pullNumber) ?? []
          list.push(row)
          map.set(row.pullNumber, list)
          return map
        }, new Map())
        const snapshot = (
          await c.query<{ id: string | null }>(
            'SELECT current_snapshot_id AS id FROM repositories WHERE workspace_id=$1 AND id=$2',
            [s.workspaceId, s.repoId],
          )
        ).rows[0]
        const issueNumbers = [...new Set([...reviewsBy.values()].flat().map((r) => r.issueNumber))]
          .filter((n): n is number => n !== null)
        const issues = new Map<number, string | null>()
        if (issueNumbers.length) {
          const rows = (
            await c.query<IssueRow>(
              `SELECT number,title,body,state,updated_at AS "updatedAt" FROM github_issues WHERE workspace_id=$1 AND repo_id=$2 AND number=ANY($3::integer[])`,
              [s.workspaceId, s.repoId, issueNumbers],
            )
          ).rows
          for (const row of rows) issues.set(row.number, row.state === 'open' ? fingerprint(row) : null)
        }
        const items = pulls.map((p) => {
          const pullLinks = links.filter((l) => l.pullNumber === p.number).map((l) => l.link)
          const inputs = { snapshotNow: snapshot?.id ?? null, links: pullLinks, issues }
          const views = (reviewsBy.get(p.number) ?? []).map((row) => ({
            row,
            view: toView(row, staleFor(row, p, inputs)),
          }))
          const latest = latestOf(views)
          return {
            ...pullDto(p, pullLinks),
            latest,
            stale: latest?.stale ?? false,
            staleReasons: latest?.staleReasons ?? [],
          }
        })
        return { items, snapshot: { id: snapshot?.id ?? null } }
      })
    },
    async detail(s: PrScope, number: number) {
      return tx(async (c) => {
        await authorize(c, s)
        const pull = await loadPull(c, s, number)
        const links = await loadLinks(c, s, number)
        const files = await loadFiles(c, s, number)
        const inputs = await reviewInputs(c, s, number)
        const reviews = (await loadReviews(c, s, number)).map((row) => ({
          row,
          view: toView(row, staleFor(row, pull, inputs)),
        }))
        const latest = latestOf(reviews)
        return {
          ...pullDto(pull, links),
          files,
          reviews: reviews.map((x) => x.view),
          latest,
          stale: latest?.stale ?? false,
          staleReasons: latest?.staleReasons ?? [],
        }
      })
    },
    async preview(
      s: PrScope,
      pullNumber: number,
      input: { modelId: string; issueNumber?: number; focus?: string },
      allowed: (endpoint: string) => boolean,
      price: (data: PrReviewDataRecord, model: Rate) => PrQuote,
    ) {
      return tx(async (c) => {
        await authorize(c, s)
        const pull = await loadPull(c, s, pullNumber, true)
        if (pull.merged) throw new Fail(409, 'PR_MERGED')
        if (pull.state !== 'open') throw new Fail(409, 'PR_CLOSED')
        if (!pull.mergeBaseSha) throw new Fail(409, 'COMPARE_UNAVAILABLE')
        const files = await loadFiles(c, s, pullNumber)
        if (!files.length) throw new Fail(422, 'NO_EVIDENCE')
        const snapshot = await currentSnapshot(c, s)
        const links = await loadLinks(c, s, pullNumber)
        const issue = await resolveIssue(c, s, pullNumber, links, input.issueNumber)
        const m = await modelFor(c, s, input.modelId)
        if (!allowed(m.endpoint)) throw new Fail(403, 'POLICY_DENIED')
        const baseFiles = await baseEvidence(c, s, snapshot.id, files)
        const data: PrReviewDataRecord = {
          snapshot,
          pull: {
            number: pull.number,
            title: pull.title,
            body: pull.body,
            state: pull.state,
            merged: pull.merged,
            draft: pull.draft,
            author: pull.author,
            baseRef: pull.baseRef,
            headRef: pull.headRef,
            baseSha: pull.baseSha,
            headSha: pull.headSha,
            mergeBaseSha: pull.mergeBaseSha,
          },
          issue: issue
            ? {
                number: issue.number,
                title: issue.title,
                body: issue.body,
                state: issue.state,
                updatedAt: issue.updatedAt,
              }
            : null,
          links,
          files,
          totalFiles: Math.max(pull.totalFiles, files.length),
          filesTruncated: pull.filesTruncated || pull.totalFiles > files.length,
          baseFiles,
          focus: input.focus ?? '',
        }
        const quote = price(data, { input: String(m.input), output: String(m.output) })
        const inserted = (
          await c.query<{ id: string }>(
            `INSERT INTO pull_reviews(workspace_id,repo_id,pull_number,actor_id,model_id,status,head_sha,base_sha,merge_base_sha,snapshot_id,snapshot_commit,issue_number,issue_digest,issue_updated_at,focus,evidence,context,estimate,ceiling,reserved,credential_version)
 VALUES($1,$2,$3,$4,$5,'preview',$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20) RETURNING id`,
            [
              s.workspaceId,
              s.repoId,
              pullNumber,
              s.userId,
              m.id,
              pull.headSha,
              pull.baseSha,
              pull.mergeBaseSha,
              snapshot.id,
              snapshot.commit,
              issue?.number ?? null,
              issue?.digest ?? null,
              issue ? new Date(issue.updatedAt) : null,
              data.focus,
              JSON.stringify(quote.evidence),
              JSON.stringify(quote.context),
              quote.estimate,
              quote.ceiling,
              quote.reserved,
              m.credentialVersion,
            ],
          )
        ).rows[0]!
        await log(c, s, 'pr.review.preview', inserted.id)
        const row = (await loadReviews(c, s, pullNumber, inserted.id))[0]!
        const inputs = await reviewInputs(c, s, pullNumber)
        return {
          review: toView(row, staleFor(row, pull, inputs)),
          evidence: quote.evidence,
          context: quote.context,
        }
      })
    },
    async confirm(
      s: PrScope,
      pullNumber: number,
      id: string,
      requestKey: string,
      allowed: (endpoint: string) => boolean,
    ) {
      return tx(async (c) => {
        await authorize(c, s)
        await policyLock(c, 'pr-review:' + s.workspaceId + ':' + s.repoId + ':' + pullNumber)
        const row = (
          await c.query<ReviewRow>(
            `SELECT ${reviewColumns} FROM ${reviewFrom} WHERE r.workspace_id=$1 AND r.repo_id=$2 AND r.pull_number=$3 AND r.id=$4 FOR UPDATE OF r`,
            [s.workspaceId, s.repoId, pullNumber, id],
          )
        ).rows[0]
        if (!row) throw new Fail(404, 'NOT_FOUND')
        const pull = await loadPull(c, s, pullNumber, true)
        const inputs = await reviewInputs(c, s, pullNumber)
        if (row.requestKey === requestKey) {
          const after = (await loadReviews(c, s, pullNumber, id))[0]!
          return toView(after, staleFor(after, pull, inputs))
        }
        if (row.requestKey !== null || row.status !== 'preview' || row.expires.getTime() <= Date.now())
          throw new Fail(409, 'ESTIMATE_STALE')
        if (pull.merged) throw new Fail(409, 'PR_MERGED')
        if (pull.state !== 'open') throw new Fail(409, 'PR_CLOSED')
        if (
          pull.headSha !== row.headSha ||
          pull.baseSha !== row.baseSha ||
          (pull.mergeBaseSha ?? '') !== row.mergeBaseSha
        )
          throw new Fail(409, 'ESTIMATE_STALE')
        const snapshot = await currentSnapshot(c, s)
        if (snapshot.id !== row.snapshotId || snapshot.commit !== row.snapshotCommit)
          throw new Fail(409, 'ESTIMATE_STALE')
        if (row.issueNumber !== null) {
          if (!inputs.links.some((l) => l.issueNumber === row.issueNumber))
            throw new Fail(409, 'ESTIMATE_STALE')
          const digest = inputs.issues.get(row.issueNumber)
          if (!digest || digest !== row.issueDigest) throw new Fail(409, 'ISSUE_STALE')
        }
        const active = await c.query(
          "SELECT 1 FROM pull_reviews WHERE workspace_id=$1 AND repo_id=$2 AND pull_number=$3 AND status IN ('queued','sending') LIMIT 1",
          [s.workspaceId, s.repoId, pullNumber],
        )
        if (active.rowCount) throw new Fail(409, 'REVIEW_IN_PROGRESS')
        const m = await modelFor(c, s, row.modelId, row.credentialVersion)
        if (!allowed(m.endpoint)) throw new Fail(403, 'POLICY_DENIED')
        const hold = await c.query(
          'UPDATE ai_models SET held=held+$3 WHERE workspace_id=$1 AND id=$2 AND spent+held+$3<=budget',
          [s.workspaceId, m.id, row.reserved],
        )
        if (!hold.rowCount) throw new Fail(429, 'BUDGET_EXHAUSTED')
        await c.query(
          "INSERT INTO ai_attempts(id,workspace_id,model_id,held,status) VALUES($1,$2,$3,$4,'reserved')",
          [id, s.workspaceId, m.id, row.reserved],
        )
        await recordAttemptHold(c, s, id, 'pr', Fail)
        const version = (
          await c.query<{ version: number }>(
            'SELECT coalesce(max(version),0)::int+1 AS version FROM pull_reviews WHERE workspace_id=$1 AND repo_id=$2 AND pull_number=$3',
            [s.workspaceId, s.repoId, pullNumber],
          )
        ).rows[0]!.version
        try {
          await c.query(
            "UPDATE pull_reviews SET version=$2,status='queued',request_key=$3,expires=now()+interval '10 minutes',ready_at=now() WHERE id=$1",
            [id, version, requestKey],
          )
        } catch (e) {
          if (e instanceof Error && 'code' in e && e.code === '23505')
            throw new Fail(409, 'IDEMPOTENCY_CONFLICT')
          throw e
        }
        await log(c, s, 'pr.review.confirm', id)
        const after = (await loadReviews(c, s, pullNumber, id))[0]!
        return toView(after, staleFor(after, pull, inputs))
      })
    },
    async next() {
      return (
        await pool.query<{ id: string }>(
          `WITH due AS (SELECT id FROM pull_reviews WHERE status='queued' AND expires>now() AND ready_at<=now() ORDER BY ready_at LIMIT 5 FOR UPDATE SKIP LOCKED)
 UPDATE pull_reviews q SET ready_at=now()+interval '30 seconds' FROM due WHERE due.id=q.id RETURNING q.id`,
        )
      ).rows
    },
    async claim(id: string, keys: (workspaceId: string) => string[], approve: (c: PrClaim) => boolean) {
      return tx(async (c) => {
        const row = (
          await c.query<
            ReviewRow & {
              workspaceId: string
              repoId: string
              actorId: string
              evidence: PrEvidenceRecord[]
              context: PrPromptContextRecord
            }
          >(
            `SELECT ${reviewColumns},r.workspace_id AS "workspaceId",r.repo_id AS "repoId",r.actor_id AS "actorId",r.evidence,r.context
 FROM ${reviewFrom} WHERE r.id=$1 AND r.status='queued' FOR UPDATE OF r`,
            [id],
          )
        ).rows[0]
        if (!row) return
        const s: PrScope = {
          workspaceId: row.workspaceId,
          userId: row.actorId,
          repoId: row.repoId,
          keys: keys(row.workspaceId),
        }
        await authorize(c, s)
        const pull = await loadPull(c, s, row.pullNumber, true)
        if (
          pull.merged ||
          pull.state !== 'open' ||
          pull.headSha !== row.headSha ||
          pull.baseSha !== row.baseSha ||
          (pull.mergeBaseSha ?? '') !== row.mergeBaseSha
        )
          throw new Fail(409, 'ESTIMATE_STALE')
        const snapshot = await currentSnapshot(c, s)
        if (snapshot.id !== row.snapshotId || snapshot.commit !== row.snapshotCommit)
          throw new Fail(409, 'ESTIMATE_STALE')
        if (row.issueNumber !== null) {
          const links = await loadLinks(c, s, row.pullNumber)
          if (!links.some((l) => l.issueNumber === row.issueNumber))
            throw new Fail(409, 'ESTIMATE_STALE')
          const issue = (
            await c.query<IssueRow>(
              `SELECT number,title,body,state,updated_at AS "updatedAt" FROM github_issues WHERE workspace_id=$1 AND repo_id=$2 AND number=$3 FOR SHARE`,
              [s.workspaceId, s.repoId, row.issueNumber],
            )
          ).rows[0]
          if (!issue || issue.state !== 'open' || fingerprint(issue) !== row.issueDigest)
            throw new Fail(409, 'ISSUE_STALE')
        }
        const files = await loadFiles(c, s, row.pullNumber)
        if (!files.length) throw new Fail(409, 'ESTIMATE_STALE')
        const m = await modelFor(c, s, row.modelId, row.credentialVersion)
        const claimed = await c.query(
          "UPDATE pull_reviews SET status='sending',sent_at=now() WHERE id=$1 AND status='queued' AND expires>now() RETURNING id",
          [id],
        )
        if (!claimed.rowCount) return
        const attempt = await c.query(
          "UPDATE ai_attempts SET status='sending',sent_at=now() WHERE id=$1 AND status='reserved'",
          [id],
        )
        if (!attempt.rowCount) throw new Fail(409, 'INVALID_STATE')
        const ready: PrClaim = {
          id,
          workspaceId: row.workspaceId,
          modelId: row.modelId,
          model: m.model,
          endpoint: m.endpoint,
          secret: m.secret,
          input: String(m.input),
          output: String(m.output),
          credentialId: m.credentialId,
          credentialVersion: m.credentialVersion,
          context: row.context,
          evidence: row.evidence,
          files,
          totalFiles: Math.max(pull.totalFiles, files.length),
          filesTruncated: pull.filesTruncated || pull.totalFiles > files.length,
          scope: { workspaceId: row.workspaceId, userId: row.actorId, repoId: row.repoId },
        }
        if (!approve(ready)) throw new Fail(403, 'POLICY_DENIED')
        return ready
      })
    },
    async finish(
      id: string,
      result: { cost: string | null; input: number | null; output: number | null; failure?: string; report?: object },
      phase: 'reserved' | 'sending',
    ) {
      await tx(async (c) => {
        const a = (
          await c.query<{ workspace_id: string; model_id: string; held: string }>(
            `UPDATE ai_attempts SET status=$2,cost=$3,input_tokens=$4,output_tokens=$5,failure=$6,finished_at=now()
 WHERE id=$1 AND status=$7 RETURNING workspace_id,model_id,held`,
            [
              id,
              result.cost === null ? 'unknown' : phase === 'reserved' ? 'released' : 'settled',
              result.cost,
              result.input,
              result.output,
              result.failure ?? null,
              phase,
            ],
          )
        ).rows[0]
        if (!a) return
        if (result.cost !== null)
          await c.query('UPDATE ai_models SET held=held-$3,spent=spent+$4 WHERE workspace_id=$1 AND id=$2', [
            a.workspace_id,
            a.model_id,
            a.held,
            result.cost,
          ])
        const ok =
          !!result.report &&
          ((
            await c.query(
              `SELECT 1 FROM pull_reviews r JOIN repositories repo ON repo.workspace_id=r.workspace_id AND repo.id=r.repo_id
 JOIN members m ON m.workspace_id=r.workspace_id AND m.user_id=r.actor_id JOIN users u ON u.id=m.user_id
 WHERE r.id=$1 AND repo.status='active' AND m.revoked_at IS NULL AND m.role IN ('owner','admin') AND u.disabled_at IS NULL`,
              [id],
            )
          ).rowCount ?? 0) > 0
        await c.query(
          `UPDATE pull_reviews SET status=$2,cost=$3,input_tokens=$4,output_tokens=$5,report=$6,failure=$7,finished_at=now() WHERE id=$1`,
          [
            id,
            ok ? 'done' : result.cost === null ? 'unknown' : 'failed',
            result.cost,
            result.input,
            result.output,
            ok && result.report ? JSON.stringify(result.report) : null,
            ok ? null : (result.failure ?? 'POLICY_DENIED'),
          ],
        )
      })
    },
    async expired() {
      await pool.query(
        "UPDATE pull_reviews SET status='failed',failure='EXPIRED',finished_at=now() WHERE status='preview' AND expires<now()",
      )
      return (
        await pool.query<{ id: string; status: 'reserved' | 'sending' }>(
          `SELECT id,CASE WHEN status='queued' THEN 'reserved' ELSE 'sending' END AS status FROM pull_reviews
 WHERE (status='queued' AND expires<now()) OR (status='sending' AND sent_at<now()-interval '3 minutes') LIMIT 100`,
        )
      ).rows
    },
  }
}
export type PullReviewStore = ReturnType<typeof pullReviewStore>
