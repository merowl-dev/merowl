// 文档只作为纯文本。按标题、空行与知识条目长度分段，保留首行。
export function sections(content: string) {
  const result: { line: number; offset: number; body: string }[] = []
  let body = '',
    line = 1
  function flush() {
    if (body.trim()) result.push({ body: body.trim(), line, offset: result.length })
    body = ''
  }
  for (const [i, raw] of content.split('\n').entries()) {
    const part = raw.trim()
    if (!part || /^#{1,6}\s/.test(part) || body.length + part.length + 1 > 300) flush()
    if (!part) continue
    if (!body) line = i + 1
    if (body) body += '\n'
    for (const ch of part) {
      if (body.length + ch.length > 300) {
        flush()
        line = i + 1
      }
      body += ch
    }
  }
  flush()
  return result
}
