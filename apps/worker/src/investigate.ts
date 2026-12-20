import type { repositoryStore, intelligenceStore } from '@merowl/storage'
import type { CodeFile, CodeMatch, ModuleMap, ContextItem, Plan } from '@merowl/contracts'
import { evidence, keywords, phaseQuote, verified, allowedMounts } from '@merowl/core'
import { randomUUID } from 'node:crypto'
type Source = ReturnType<typeof repositoryStore>['code']
type Run = NonNullable<Awaited<ReturnType<ReturnType<typeof intelligenceStore>['claim']>>>

export async function recheck(source: Source, run: Run, store: ReturnType<typeof intelligenceStore>) {
  if (!verified(run.evidence) || !allowedMounts(run.workspaceId).includes(run.mount))
    throw Error('EVIDENCE_INVALID')
  for (const e of run.evidence) {
    const material = run.context?.materialId
    if (material && material !== e.fileId) throw Error('EVIDENCE_INVALID')
    const doc = material ? await store.material(run.scope, material) : undefined
    const file = doc
      ? { content: doc.content, oid: doc.digest, path: '资料/' + doc.name }
      : await source.file(run.scope, run.scope.snapshotId, e.fileId)
    if (
      file.content === null ||
      file.oid !== e.oid ||
      file.path !== e.path ||
      e.line < 1 ||
      e.endLine < e.line ||
      file.content
        .split('\n')
        .slice(e.line - 1, e.endLine)
        .join('\n') !== e.excerpt
    )
      throw Error('EVIDENCE_INVALID')
  }
}

// 工具参数只能是检索词或本次快照内已有的标识符。禁止模型指定 URL、路径或命令。
export async function investigate(source: Source, run: Run, plan: Plan) {
  const s = run.scope,
    snapshot = s.snapshotId
  const trace: string[] = []
  const retained: ContextItem[] = []
  const fits = (items: ContextItem[]) => {
    try {
      phaseQuote('report', run.question, items, run, plan, run.context?.knowledge)
      return true
    } catch {
      return false
    }
  }
  for (const item of run.evidence) if (fits([...retained, item])) retained.push(item)
  const seed = retained[0]
  const candidates: { fileId: string; line: number }[] = []
  const search = async (term: string, kind: 'text' | 'symbol' | 'call') => {
    if (!term) return
    const res = await source.search(s, snapshot, term, kind)
    const hits: CodeMatch[] = res.items
    trace.push(
      `${{ call: '调用', symbol: '定义', text: '正文' }[kind]} · ${term} · ${hits.length} 处${res.truncated ? '以上' : ''}`,
    )
    candidates.push(...hits.slice(0, 4))
  }
  if (plan.tool !== 'related') await search(plan.query, plan.tool)
  if (seed || plan.tool === 'related') {
    const map: ModuleMap | null = (await source.graph(s, snapshot)).graph
    const tree: CodeFile[] = await source.tree(s, snapshot)
    const ids = new Map(tree.map((f) => [f.path, f.fileId]))
    const related = (map?.edges ?? [])
      .filter(
        (edge) =>
          edge.target &&
          (edge.source.path === seed?.path || edge.target.path === seed?.path || edge.label === plan.query),
      )
      .slice(0, 6)
    trace.push('图谱 · ' + related.length + ' 条相关依赖或调用候选')
    for (const edge of related) {
      for (const point of [edge.target, edge.source]) {
        const fileId = point && ids.get(point.path)
        if (fileId && point) candidates.push({ fileId, line: point.line })
      }
    }
  }
  if (plan.tool !== 'symbol') await search(plan.query, 'symbol')
  if (plan.tool !== 'call') await search(plan.query, 'call')
  if (!candidates.length && plan.tool !== 'text') await search(plan.query, 'text')
  if (!candidates.length) for (const term of keywords(run.question).slice(0, 2)) await search(term, 'text')
  const seen = new Set<string>()
  for (const match of candidates) {
    if (retained.length >= 5 || seen.size >= 10) break
    const key = match.fileId + ':' + match.line
    if (
      seen.has(key) ||
      retained.some((e) => e.fileId === match.fileId && match.line >= e.line && match.line <= e.endLine)
    )
      continue
    seen.add(key)
    const f = await source.file(s, snapshot, match.fileId)
    if (!f.content) continue
    const lines = f.content.split('\n')
    if (lines.at(-1) === '') lines.pop()
    const line = Math.max(1, match.line - 2),
      endLine = Math.min(lines.length, match.line + 5)
    const excerpt = lines.slice(line - 1, endLine).join('\n')
    if (!excerpt.trim() || Buffer.byteLength(excerpt) > 2200) continue
    const [extra] = evidence([{ path: f.path, fileId: match.fileId, oid: f.oid, line, endLine, excerpt }])
    if (extra && fits([...retained, extra])) retained.push(extra)
  }
  const items = evidence(
    retained.map(({ fileId, path, line, endLine, oid, excerpt }) => ({
      fileId,
      path,
      line,
      endLine,
      oid,
      excerpt,
    })),
  )
  trace.push(`回读 ${seen.size} 个候选位置，复核 ${items.length} 个片段`)
  if (!run.context) throw Error('MISSING_CONTEXT')
  return {
    id: randomUUID(),
    ...phaseQuote('report', run.question, items, run, plan, run.context?.knowledge),
    context: { ...run.context, plan, trace },
  }
}
