import type { repositoryStore, intelligenceStore } from '@merowl/storage'
import type { CodeFile, CodeMatch, ModuleMap, ContextItem, Plan } from '@merowl/contracts'
import { evidence, keywords, phaseQuote, verified, allowedMounts } from '@merowl/core'
import { flowFor, windows, enclosingFunction } from './review-flow'
import { randomUUID } from 'node:crypto'
type Source = ReturnType<typeof repositoryStore>['code']
type Run = NonNullable<Awaited<ReturnType<ReturnType<typeof intelligenceStore>['claim']>>>

export async function recheck(source: Source, run: Run, store: ReturnType<typeof intelligenceStore>) {
  if (!verified(run.evidence) || !allowedMounts(run.workspaceId).includes(run.mount))
    throw Error('EVIDENCE_INVALID')
  const complete = new Set<string>()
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
    if (
      'symbols' in file &&
      file.symbols.some(
        (sym) =>
          ['function', 'method'].includes(sym.kind) && sym.line === e.line && sym.endLine === e.endLine,
      )
    )
      complete.add(e.id)
  }
  return complete
}

// 工具参数只能是检索词或本次快照内已有的标识符。禁止模型指定 URL、路径或命令。
export function needsRefinement(
  phase: string | null,
  adaptive: boolean,
  complete: number,
  hasEvidence: boolean,
) {
  return phase === 'plan' && adaptive && complete === 0 && hasEvidence
}
export function reviewRates<T extends { input: string; output: string }>(
  run: T,
  reviewer?: { input?: string; output?: string },
) {
  return reviewer ? { ...run, input: reviewer.input ?? '0', output: reviewer.output ?? '0' } : run
}

export async function investigate(source: Source, run: Run, plan: Plan, refine = false) {
  const s = run.scope,
    snapshot = s.snapshotId
  const trace: string[] = [...(run.context?.trace ?? [])]
  const phase = refine ? 'refine' : 'report'
  const reviewer = !refine ? run.context?.reviewer : undefined
  const rates = reviewRates(run, reviewer)
  if (run.issueTask)
    trace.push(
      refine
        ? '缺少完整定义，追加一次检索规划'
        : run.phase === 'refine'
          ? '补查已达上限，进入最终复核'
          : '直接进入复核',
    )
  const retained: ContextItem[] = []
  const first = run.evidence[0]
  if (run.issueTask) {
    const control = first ? await flowFor(first) : undefined
    plan = {
      ...plan,
      hypothesis: '独立复核，不预设结论，按实际返回值解释。',
      check: control?.fact ?? '沿条件、提前退出与最终返回值独立核对，反例只能改变输入，不能改写代码。',
    }
    trace.push(control?.fact ?? '独立复核：隐藏首轮假设，依据代码与反例重新判断')
  }
  const fits = (items: ContextItem[]) => {
    try {
      phaseQuote(phase, run.question, items, rates, plan, run.context?.knowledge)
      return true
    } catch {
      return false
    }
  }
  for (const item of run.evidence) if (fits([...retained, item])) retained.push(item)
  const seed = retained[0]
  // 补检优先保留问题指向的函数，给反例和测试留出独立空间。
  if (run.issueTask && seed) retained.splice(1)
  const candidates: { fileId: string; line: number; path?: string }[] = []
  const search = async (term: string, kind: 'text' | 'symbol' | 'call') => {
    if (!term) return
    const res = await source.search(s, snapshot, term, kind)
    const hits: CodeMatch[] = res.items
    trace.push(
      `${{ call: '调用', symbol: '定义', text: '正文' }[kind]} · ${term} · ${hits.length} 处${res.truncated ? '以上' : ''}`,
    )
    candidates.push(...hits.slice(0, 4))
  }
  if (run.issueTask && seed) {
    const definition = await source.file(s, snapshot, seed.fileId)
    const enclosing = enclosingFunction(definition.symbols, seed.line, seed.endLine)
    if (enclosing && definition.content && (enclosing.line < seed.line || enclosing.endLine > seed.endLine)) {
      const lines = definition.content.split('\n')
      const spans = windows(lines, enclosing.line, enclosing.endLine, plan.query)
      for (const { line, endLine } of spans) {
        if (retained.length >= 4 || (line >= seed.line && endLine <= seed.endLine)) continue
        const excerpt = lines.slice(line - 1, endLine).join('\n')
        const [extra] = evidence([
          { fileId: seed.fileId, path: seed.path, oid: seed.oid, line, endLine, excerpt },
        ])
        if (extra && Buffer.byteLength(excerpt) <= 2600 && fits([...retained, extra])) retained.push(extra)
      }
      trace.push('长函数分段：入口、出口与条件候选，共保留 ' + retained.length + ' 段，未覆盖完整函数')
    }
    const name = enclosing?.name ?? seed?.excerpt.match(/(?:function|def|fun)\s+([A-Za-z_$][\w$]*)/)?.[1]
    if (name) {
      await search(name, 'call')
      await search(name, 'text')
      candidates.sort(
        (a, b) => Number(!/test|spec/i.test(a.path ?? '')) - Number(!/test|spec/i.test(b.path ?? '')),
      )
    }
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
  if (run.issueTask && seed) {
    const expanded = new Set<string>()
    // 每一跳只从上一跳命中的定义提取调用，不让模型指定文件。
    let frontier = [{ fileId: seed.fileId, line: seed.line, endLine: seed.endLine }]
    const seenFiles = new Set<string>()
    for (let hop = 1; hop <= 2 && frontier.length && expanded.size < 4; hop++) {
      const next: typeof frontier = []
      for (const item of frontier.slice(0, 2)) {
        const key = item.fileId + ':' + item.line
        if (seenFiles.has(key)) continue
        seenFiles.add(key)
        const file = await source.file(s, snapshot, item.fileId)
        const names = file.symbols.filter(
          (x) =>
            x.kind === 'call' &&
            x.line >= item.line &&
            x.line <= item.endLine &&
            /^[A-Za-z_$][\w$]{2,79}$/.test(x.name),
        )
        const priority = (name: string) =>
          run.question.includes(name) || plan.query.includes(name) ? 2 : /[A-Z_]/.test(name) ? 1 : 0
        const terms = [...new Set(names.map((x) => x.name))]
          .filter((name) => !expanded.has(name))
          .sort((a, b) => priority(b) - priority(a))
        for (const term of terms.slice(0, 2)) {
          if (expanded.size >= 4) break
          expanded.add(term)
          const hits = await source.search(s, snapshot, term, 'symbol')
          for (const hit of hits.items.slice(0, 2)) {
            next.push(hit)
            candidates.splice(Math.min(2, candidates.length), 0, hit)
          }
        }
      }
      trace.push('调用链第 ' + hop + ' 跳 · 新定义候选 ' + next.length)
      frontier = next
    }
    trace.push(
      '跨函数补查 ' +
        expanded.size +
        ' 个调用目标，' +
        (frontier.length ? '达到跳数或检索上限' : '没有新增定义，停止扩展'),
    )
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
    const fn = f.symbols
      .filter(
        (x) =>
          ['function', 'method'].includes(x.kind) &&
          x.line <= match.line &&
          match.line <= x.endLine &&
          x.endByte - x.startByte <= 2600,
      )
      .sort((a, b) => a.endLine - a.line - (b.endLine - b.line))[0]
    const line = fn?.line ?? Math.max(1, match.line - 2),
      endLine =
        fn?.endLine ??
        Math.min(lines.length, match.line + (run.issueTask && /test|spec/i.test(f.path) ? 11 : 5))
    const excerpt = lines.slice(line - 1, endLine).join('\n')
    if (!excerpt.trim() || Buffer.byteLength(excerpt) > 2600) continue
    const [extra] = evidence([{ path: f.path, fileId: match.fileId, oid: f.oid, line, endLine, excerpt }])
    if (extra && fits([...retained, extra])) retained.push(extra)
  }
  if (run.issueTask)
    for (const item of run.evidence.slice(1)) {
      if (retained.length < 5 && !retained.some((e) => e.digest === item.digest) && fits([...retained, item]))
        retained.push(item)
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
  trace.push(
    retained.length >= 5
      ? '停止：证据段数达到上限'
      : seen.size >= 10
        ? '停止：回读达到上限'
        : '停止：可用候选已检查',
  )
  trace.push(`回读 ${seen.size} 个候选位置，复核 ${items.length} 个片段`)
  if (!run.context) throw Error('MISSING_CONTEXT')
  return {
    id: randomUUID(),
    refine,
    ...phaseQuote(phase, run.question, items, rates, plan, run.context?.knowledge),
    context: {
      ...run.context,
      ...(reviewer ? { model: reviewer.model, endpoint: reviewer.endpoint } : {}),
      plan,
      trace,
    },
  }
}
