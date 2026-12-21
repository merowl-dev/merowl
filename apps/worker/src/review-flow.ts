import { branchFacts } from '@merowl/analysis'
import type { ContextItem } from '@merowl/contracts'
export async function flowFor(seed: ContextItem) {
  const f = await branchFacts(seed.path, seed.excerpt, seed.line)
  if (!f) return
  return {
    ...f,
    fact: `第 ${f.branches.join('、')} 行的条件分别向 ${f.name} 追加原因，第 ${f.line} 行 ${f.decision} = !${f.name}.length。固定各条件真假时，交换追加顺序不影响是否为空。`,
  }
}
export function windows(lines: string[], start: number, end: number, query: string) {
  const focus: number[] = [start, end]
  const word = query.trim().toLowerCase()
  for (let n = start; n <= end && focus.length < 6; n++) {
    const text = lines[n - 1] ?? ''
    if (word && text.toLowerCase().includes(word)) focus.push(n)
  }
  for (let n = end; n >= start && focus.length < 10; n--)
    if (/\b(return|throw|if|else|switch|case|when|except|raise)\b/.test(lines[n - 1] ?? '')) focus.push(n)
  const spans: { line: number; endLine: number }[] = []
  for (const n of focus) {
    if (spans.some((s) => n >= s.line && n <= s.endLine)) continue
    const line = Math.max(n - 3, start),
      endLine = Math.min(n + 4, end)
    spans.push({ line, endLine })
  }
  return spans.slice(0, 4)
}

export function enclosingFunction<T extends { kind: string; line: number; endLine: number }>(
  symbols: T[],
  line: number,
  end: number,
) {
  const coverage = (x: T) => Math.min(x.endLine, end) - Math.max(x.line, line)
  return symbols
    .filter((x) => ['function', 'method'].includes(x.kind) && coverage(x) >= 0)
    .sort((a, b) => coverage(b) - coverage(a) || a.endLine - a.line - (b.endLine - b.line))[0]
}
