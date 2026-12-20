import type { CodeFile } from '@merowl/contracts'
export type TreeEntry = { path: string; title: string; depth: number; file?: CodeFile }
export function directory(files: CodeFile[], folded: Set<string>) {
  const nodes: TreeEntry[] = []
  const seen = new Set<string>()
  for (const file of [...files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))) {
    const parts = file.path.split('/')
    let path = ''
    for (const [depth, title] of parts.entries()) {
      path = path ? path + '/' + title : title
      if (depth === parts.length - 1) nodes.push({ path, title, depth, file })
      else {
        if (!seen.has(path)) nodes.push({ path, title, depth })
        seen.add(path)
        if (folded.has(path)) break
      }
    }
  }
  return nodes
}
export function sourceLines(content: string) {
  if (!content) return []
  const lines = content.split('\n')
  if (content.endsWith('\n')) lines.pop()
  return lines.map((s) => s.replace(/\r$/, ''))
}
export function tokens(value: string, language: string | null) {
  if (!language || language === 'text' || value.length > 2048) return [{ value, style: '' }]
  const pattern =
    /("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`[^`]*`|\/\/.*|#.*|\b(?:function|class|interface|def|async|await|import|from|export|return|if|else|for|while|type|val|var|let|const|fun|try|catch|throw|package|public|private|static|void|new|extends|implements|true|false|null|None|True|False|in|as|pass|yield|break|continue|int|string|number|boolean)\b|\b\d+(?:\.\d+)?\b)/g
  return value
    .split(pattern)
    .filter((s) => s !== undefined)
    .map((s, i) => ({
      value: s,
      style:
        i % 2 === 0
          ? ''
          : s.startsWith('//') || s.startsWith('#')
            ? 'comment'
            : /^['"`]/.test(s)
              ? 'str'
              : /^\d/.test(s)
                ? 'num'
                : 'keyword',
    }))
}
export function locationHash(repo: string, snapshot: string, file: string, start: number, end: number) {
  return '#code/' + [repo, snapshot, file, start, end].join('/')
}
export function parseHash(value: string) {
  const m = /^#code\/([a-f0-9-]{36})\/([a-f0-9-]{36})\/([a-f0-9-]{36})\/(\d{1,7})\/(\d{1,7})$/.exec(value)
  if (!m || !Number(m[4]) || Number(m[5]) < Number(m[4])) return
  return { repo: m[1]!, snapshot: m[2]!, file: m[3]!, line: Number(m[4]), end: Number(m[5]) }
}
