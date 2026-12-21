import type { Node } from 'web-tree-sitter'

// 只处理同一语句块中向局部数组追加原因并判空的模式。无法确定的写操作终止推断。
export function accumulation(root: Node, offset: number) {
  const stack = [root]
  while (stack.length) {
    const node = stack.pop()!
    const children = node.namedChildren.filter((n): n is Node => !!n)
    if (node.type !== 'statement_block') {
      stack.push(...children)
      continue
    }
    let name = '',
      branches: number[] = []
    const statements = [...children]
    while (statements.length) {
      const child = statements.shift()!
      if (
        name &&
        child.type === 'if_statement' &&
        !child.childForFieldName('alternative') &&
        child.childForFieldName('consequence')?.type === 'statement_block' &&
        /^\(\w+\)$/.test(child.childForFieldName('condition')?.text ?? '')
      ) {
        statements.unshift(
          ...(child.childForFieldName('consequence')?.namedChildren ?? []).filter((n): n is Node => !!n),
        )
        continue
      }
      const text = child.text
      const init = /^const\s+([a-zA-Z_$][\w$]*)(?:\s*:\s*string\[\])?\s*=\s*\[\]\s*;?$/.exec(text)
      if (init) {
        name = init[1]!
        branches = []
        continue
      }
      if (name && child.type === 'lexical_declaration' && !text.includes(name) && !text.includes('return'))
        continue
      if (!name || child.type === 'comment') continue
      const end = /^const\s+([\w$]+)\s*=\s*!\s*([\w$]+)\.length\s*;?$/.exec(text)
      if (end && end[2] === name && branches.length >= 2)
        return { name, decision: end[1]!, line: offset + child.startPosition.row, branches }
      const guards = child.type === 'if_statement' && !child.childForFieldName('alternative') ? child : null
      const body = guards?.childForFieldName('consequence')
      const condition = guards?.childForFieldName('condition')
      const push = /^([\w$]+)\.push\((?:'[^'\\]*'|"[^"\\]*")\);?$/.exec(body?.text ?? '')
      if (
        push &&
        push[1] === name &&
        condition &&
        !condition.text.includes(name) &&
        !/\b(?:return|throw|await|yield)\b|\+\+|--|(?<![=!<>])=(?![=>])/.test(condition.text)
      ) {
        branches.push(offset + child.startPosition.row)
      } else {
        name = ''
        branches = []
      }
    }
  }
}
