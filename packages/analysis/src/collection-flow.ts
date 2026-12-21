import type { Node } from 'web-tree-sitter'

// 对完整语句块做保守匹配。只接受初始化、独立条件追加和最终判空。
export function collectionFlow(root: Node, offset: number, language: string) {
  const python = language === 'python',
    kotlin = language === 'kotlin'
  const start = python
    ? /^(\w+)\s*=\s*\[\]$/
    : kotlin
      ? /^val\s+(\w+)\s*=\s*(?:mutableListOf|arrayListOf)<[\w.]+>\(\)$/
      : /^(?:final\s+)?(?:List<\w+>|ArrayList<\w+>|var)\s+(\w+)\s*=\s*new ArrayList<\w*>\(\);$/
  const finish = python
    ? /^(\w+)\s*=\s*not\s+(\w+)$/
    : kotlin
      ? /^val\s+(\w+)\s*=\s*(\w+)\.isEmpty\(\)$/
      : /^(?:final\s+)?boolean\s+(\w+)\s*=\s*(\w+)\.isEmpty\(\);$/
  const stack = [root]
  while (stack.length) {
    const node = stack.pop()!
    const children = node.namedChildren.filter((n): n is Node => !!n)
    if (node.type !== (kotlin ? 'statements' : 'block')) {
      stack.push(...children)
      continue
    }
    let name = '',
      branches: number[] = []
    for (const child of children) {
      if (child.type.includes('comment')) continue
      const init = start.exec(child.text)
      if (init) {
        name = init[1]!
        branches = []
        continue
      }
      if (!name) continue
      const result = finish.exec(child.text)
      if (result && result[2] === name && branches.length >= 2)
        return { name, decision: result[1]!, line: offset + child.startPosition.row, branches }
      const condition = kotlin ? child.firstNamedChild : child.childForFieldName('condition')
      const consequence = kotlin ? child.namedChild(1) : child.childForFieldName('consequence')
      const push = consequence?.text
        .replace(/^\{\s*|\s*\}$/g, '')
        .trim()
        .match(/^(\w+)\.(add|append)\((?:"[^"$\\]*"|'[^'\\]*')\);?$/)
      if (
        child.type === (kotlin ? 'if_expression' : 'if_statement') &&
        child.namedChildCount === 2 &&
        condition &&
        !condition.text.includes(name) &&
        !/(?:\+\+|--|(?<![=!<>])=(?![=>]))/.test(condition.text) &&
        push?.[1] === name &&
        push[2] === (python ? 'append' : 'add')
      )
        branches.push(offset + child.startPosition.row)
      else name = ''
    }
  }
}
