// 仅对逐行直接使用布尔形参的追加分支代入实参。遇到复杂表达式放弃计算。
export function literalDecision(
  source: string,
  start: number,
  question: string,
  facts: { line: number; decision: string; branches: number[] },
) {
  const lines = source.trim().split('\n')
  const signature =
    /^(?:(?:export|public|private|static|final)\s+)*(?:boolean|function|fun|def)\s+([A-Za-z_]\w*)\s*\(([^()]*)\)\s*(?::\s*(?:Boolean|boolean)?)?\s*\{?$/.exec(
      lines[0]?.trim() ?? '',
    )
  if (!signature || !signature[1] || !signature[2]) return
  const names = signature[2]
    .split(',')
    .map((x) => /^(?:boolean\s+)?([a-zA-Z_]\w*)(?:\s*:\s*(?:bool|Boolean|boolean))?$/.exec(x.trim())?.[1])
  if (names.includes(undefined) || new Set(names).size !== names.length) return
  const calls = [...question.matchAll(/([a-zA-Z_]\w*)\s*\(([^()]*)\)/g)].filter((m) => m[1] === signature[1])
  if (calls.length !== 1) return
  const args = calls[0]?.[2]?.split(',').map((x) => x.trim().toLowerCase())
  if (!args || args.length !== names.length || args.some((v) => !['true', 'false'].includes(v))) return
  let empty = true
  if (facts.line - start !== facts.branches.length + 2) return
  for (const [i, row] of facts.branches.entries()) {
    if (row - start !== i + 2) return
    const check = /^if\s*(?:\(\s*(\w+)\s*\)|\s+(\w+)\s*:)/.exec(lines[row - start]?.trim() ?? '')
    if (!check) return
    const index = names.indexOf(check[1] ?? check[2])
    if (index < 0) return
    if (args[index] === 'true') empty = false
  }
  return facts.decision + '=' + empty
}
