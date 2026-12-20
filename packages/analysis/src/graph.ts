import { posix } from 'node:path'
import type { SymbolHit } from './index'
export type GraphFile = { path: string; language: string; symbols: SymbolHit[] }
type Target = { path: string; line: number; name: string }
export type Edge = {
  kind: 'dependency' | 'call'
  source: Target
  target: Target | null
  label: string
  reason: 'path' | 'local' | 'import' | 'ambiguous' | 'unknown' | 'name'
}
const family = (language: string) =>
  ['tsx', 'typescript', 'javascript'].includes(language)
    ? 'js'
    : ['java', 'kotlin'].includes(language)
      ? 'jvm'
      : language

// 仅在同一快照中建边。类型导入不作为运行时调用依据。
export function moduleGraph(files: GraphFile[]) {
  const paths = new Set(files.map((f) => f.path))
  const packages = new Map<string, Set<string>>()
  const defs = new Map<string, Target[]>()
  const edges: Edge[] = []
  const modules = new Map<string, { path: string; files: number; definitions: number }>()
  const familyKey = (f: GraphFile, name: string) => family(f.language) + '#' + name
  for (const f of files) {
    const dir = posix.dirname(f.path)
    const group = modules.get(dir) ?? { path: dir, files: 0, definitions: 0 }
    group.files++
    modules.set(dir, group)
    const pkg = f.symbols.find((s) => s.kind === 'package')?.name
    for (const sym of f.symbols) {
      if (['package', 'import', 'typeImport', 'call'].includes(sym.kind)) continue
      group.definitions++
      if (pkg && !sym.owner) {
        const key = pkg + '.' + sym.name
        const hits = packages.get(key) ?? new Set<string>()
        hits.add(f.path)
        packages.set(key, hits)
      }
      if (!['method', 'function', 'constructor', 'class'].includes(sym.kind)) continue
      const key = familyKey(f, sym.name),
        rows = defs.get(key) ?? []
      if (rows.length < 100) rows.push({ path: f.path, line: sym.line, name: sym.name })
      defs.set(key, rows)
    }
  }
  function resolve(f: GraphFile, name: string) {
    const lang = family(f.language)
    if (lang === 'jvm') return Array.from(packages.get(name) ?? [])
    let candidates: string[] = []
    if (lang === 'js' && name.startsWith('.')) {
      const root = posix.join(posix.dirname(f.path), name)
      candidates = [
        root,
        ...['ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'mts', 'cts'].flatMap((ext) => [
          root + '.' + ext,
          root + '/index.' + ext,
        ]),
      ]
    } else if (lang === 'python') {
      const dots = name.match(/^\.+/)?.[0].length ?? 0
      const root = posix.join(
        dots ? posix.dirname(f.path) : '',
        '../'.repeat(Math.max(0, dots - 1)),
        name.slice(dots).replaceAll('.', '/'),
      )
      candidates = [root + '.py', root + '/__init__.py']
    }
    return candidates.filter((x) => paths.has(x))
  }
  let truncated = false
  for (const f of files) {
    const imports = new Set<string>()
    for (const sym of f.symbols) {
      if (!['import', 'typeImport'].includes(sym.kind)) continue
      const matches = resolve(f, sym.name)
      const path = matches.length === 1 ? matches[0] : undefined
      if (path && sym.kind === 'import') imports.add(path)
      if (edges.length >= 6000) {
        truncated = true
        break
      }
      edges.push({
        source: { path: f.path, line: sym.line, name: sym.name },
        target: path ? { path, line: 1, name: path } : null,
        kind: 'dependency',
        label: sym.kind === 'typeImport' ? '类型 · ' + sym.name : sym.name,
        reason: path ? 'path' : matches.length ? 'ambiguous' : 'unknown',
      })
    }
    for (const sym of f.symbols) {
      if (sym.kind !== 'call') continue
      if (edges.length >= 6000) {
        truncated = true
        break
      }
      const hits = defs.get(familyKey(f, sym.name)) ?? []
      const local = hits.filter((h) => h.path === f.path),
        linked = hits.filter((h) => imports.has(h.path))
      const best = local.length ? local : linked.length ? linked : hits
      const target = best.length === 1 && hits.length < 100 ? best[0]! : null
      edges.push({
        kind: 'call',
        source: { path: f.path, line: sym.line, name: sym.owner || '顶层' },
        target,
        label: sym.name,
        reason: target
          ? local.length
            ? 'local'
            : linked.length
              ? 'import'
              : 'name'
          : hits.length
            ? 'ambiguous'
            : 'unknown',
      })
    }
  }
  return {
    modules: [...modules.values()].sort((a, b) => b.files - a.files || a.path.localeCompare(b.path)),
    edges,
    truncated,
  }
}
