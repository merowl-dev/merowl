import { moduleGraph, type SymbolHit, analyze, indexVersion, languageFor } from '@merowl/analysis'
import type { IndexData } from '@merowl/storage'
type File = { path: string; oid: string }
type Cached = { oid: string; language: string; status: string; size: number; symbols?: SymbolHit[] }
type Reader = (oids: string[], sizeOnly: boolean) => Promise<Buffer>
export const revision = indexVersion + '-policy1'
export async function buildIndex(
  files: File[],
  prior: { paths: File[]; cache: Cached[] },
  read: Reader,
  check: () => Promise<boolean>,
) {
  if (files.length > 30000) throw Error('INDEX_LIMIT')
  const before = new Map(prior.paths.map((f) => [f.path, f.oid]))
  const cached = new Map(prior.cache.map((c) => [c.oid + ':' + c.language, c]))
  const stats = { added: 0, modified: 0, deleted: 0, reused: 0, computed: 0, skipped: 0 }
  const languages: IndexData['languages'] = [],
    artifacts: IndexData['artifacts'] = []
  const missing = new Map<string, { oid: string; language: string }>()
  let size = 0
  const used = new Set<string>()
  for (const f of files) {
    if (!before.has(f.path)) stats.added++
    else if (before.get(f.path) !== f.oid) stats.modified++
    before.delete(f.path)
    const language = languageFor(f.path)
    const key = f.oid + ':' + language
    languages.push({ ...f, language })
    const old = cached.get(key)
    if (old) {
      stats.reused++
      if (!used.has(key)) size += old.size
    } else missing.set(key, { oid: f.oid, language })
    used.add(key)
  }
  stats.deleted = before.size
  const work = [...missing.values()]
  const required = new Map<string, number>()
  for (let i = 0; i < work.length; i += 500) {
    if (!(await check())) throw Error('SOURCE_DENIED')
    const group = work.slice(i, i + 500)
    const sizes = (
      await read(
        group.map((f) => f.oid),
        true,
      )
    )
      .toString()
      .trim()
      .split('\n')
    group.forEach((f, j) => {
      const length = Number(sizes[j])
      if (!Number.isSafeInteger(length) || length < 0) throw Error('MISSING_BLOB')
      if (length <= 262144) {
        size += length
        required.set(f.oid, length)
      }
    })
  }
  if (size > 24 * 1024 * 1024) throw Error('INDEX_LIMIT')
  const eligible = work.filter((f) => required.has(f.oid))
  for (const f of work)
    if (!required.has(f.oid)) artifacts.push({ ...f, content: null, status: 'oversize', symbols: [] })
  for (let i = 0; i < eligible.length; i += 16) {
    if (!(await check())) throw Error('SOURCE_DENIED')
    const group = eligible.slice(i, i + 16)
    const data = await read(
      group.map((f) => f.oid),
      false,
    )
    let offset = 0
    for (const f of group) {
      const end = data.indexOf(10, offset)
      const length = required.get(f.oid)!
      if (
        end < 0 ||
        data.toString('ascii', offset, end) !== f.oid + ' blob ' + length ||
        data[end + 1 + length] !== 10
      )
        throw Error('MISSING_BLOB')
      const raw = data.subarray(end + 1, end + 1 + length)
      offset = end + length + 2
      if (raw.includes(0)) {
        artifacts.push({ ...f, content: null, status: 'binary', symbols: [] })
        continue
      }
      let content: string
      try {
        content = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(raw)
      } catch {
        artifacts.push({ ...f, content: null, status: 'unsupported', symbols: [] })
        continue
      }
      const result = await analyze(f.language, content)
      artifacts.push({ ...f, content, ...result })
    }
  }
  stats.computed = artifacts.length
  const omitted = new Set(
    [...artifacts, ...prior.cache]
      .filter((x) => ['binary', 'unsupported', 'oversize'].includes(x.status))
      .map((f) => f.oid + ':' + f.language),
  )
  stats.skipped = languages.filter((f) => omitted.has(f.oid + ':' + f.language)).length
  const byBlob = new Map([...prior.cache, ...artifacts].map((a) => [a.oid + ':' + a.language, a]))
  const graph = moduleGraph(
    languages.map((file) => ({
      ...file,
      symbols: byBlob.get(file.oid + ':' + file.language)?.symbols ?? [],
    })),
  )
  // 复用包括缓存命中在内的整个索引。目录只存定位信息，不复制源码。
  const catalog = languages.flatMap((f) => {
    const a = byBlob.get(f.oid + ':' + f.language)
    if (!a || !['parsed', 'partial', 'text'].includes(a.status)) return []
    const document = /\.(?:md|markdown|mdx|txt|rst|adoc)$/i.test(f.path) || /(^|\/)README$/i.test(f.path)
    const defs = (a.symbols ?? []).filter(
      (s) => !['import', 'typeImport', 'call', 'package'].includes(s.kind),
    )
    return [
      {
        path: f.path,
        document,
        line: defs[0]?.line ?? 1,
        names: defs.slice(0, 4).map((s) => s.name.slice(0, 48)),
      },
    ]
  })
  return { version: revision, stats, languages, artifacts, graph: { ...graph, catalog } }
}
