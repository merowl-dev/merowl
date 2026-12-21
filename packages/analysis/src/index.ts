import { Parser, Language, type Node } from 'web-tree-sitter'
import { collectionFlow } from './collection-flow'
import { accumulation } from './flow'
import { extname } from 'node:path'

export const indexVersion = 'treesitter-0.25.10-grammars-0.1.13-r2'
const extensions: Record<string, string> = {
  js: 'javascript',
  mjs: 'javascript',
  jsx: 'javascript',
  cjs: 'javascript',
  ts: 'typescript',
  mts: 'typescript',
  cts: 'typescript',
  tsx: 'tsx',
  java: 'java',
  kt: 'kotlin',
  kts: 'kotlin',
  py: 'python',
  pyi: 'python',
}
export function languageFor(path: string) {
  const ext = extname(path).slice(1).toLowerCase()
  return Object.hasOwn(extensions, ext) ? extensions[ext]! : 'text'
}
export type SymbolHit = {
  name: string
  kind: string
  line: number
  endLine: number
  startByte: number
  endByte: number
  owner: string
}
const types: Record<string, string> = {
  class_declaration: 'class',
  class_definition: 'class',
  abstract_class_declaration: 'class',
  object_declaration: 'object',
  record_declaration: 'record',
  enum_declaration: 'enum',
  interface_declaration: 'interface',
  type_alias_declaration: 'type',
  function_declaration: 'function',
  generator_function_declaration: 'function',
  function_definition: 'function',
  method_declaration: 'method',
  method_definition: 'method',
  constructor_declaration: 'constructor',
  call_expression: 'call',
  method_invocation: 'call',
  call: 'call',
  new_expression: 'call',
  object_creation_expression: 'call',
}
const languages = new Map<string, Promise<Language>>()
let init: Promise<void> | undefined
async function grammar(name: string) {
  if (!Object.values(extensions).includes(name)) throw Error('unsupported grammar')
  await (init ??= Parser.init())
  let grammar = languages.get(name)
  if (!grammar) {
    grammar = Language.load(require.resolve('tree-sitter-wasms/out/tree-sitter-' + name + '.wasm'))
    languages.set(name, grammar)
  }
  return grammar
}
function info(node: Node) {
  if (
    [
      'import_statement',
      'import_from_statement',
      'import_declaration',
      'import_header',
      'package_declaration',
      'package_header',
      'export_statement',
    ].includes(node.type)
  ) {
    const src = node.childForFieldName('source')?.text
    if (node.type === 'export_statement' && !src) return
    const raw = node.text.slice(0, 512).trim()
    const name = src ? src.slice(1, -1) : raw.match(/^(?:from|import(?:\s+static)?|package)\s+([\w.]+)/u)?.[1]
    if (name)
      return {
        kind: node.type.startsWith('package')
          ? 'package'
          : /^import\s+type\s/.test(raw)
            ? 'typeImport'
            : 'import',
        name,
      }
    return
  }
  let kind = types[node.type]
  if (
    node.type === 'variable_declarator' &&
    ['arrow_function', 'function_expression', 'generator_function'].includes(
      node.childForFieldName('value')?.type ?? '',
    )
  )
    kind = 'function'
  if (!kind) return
  let name = node.childForFieldName('name')
  if (kind === 'call') {
    const callee =
      name ??
      node.childForFieldName('function') ??
      node.childForFieldName('constructor') ??
      node.childForFieldName('type') ??
      node.firstNamedChild
    if (!callee || callee.type === 'call_expression' || callee.type === 'call') return
    const prop = callee.childForFieldName('property') ?? callee.childForFieldName('attribute') ?? callee
    const value = prop.text.match(/[\p{L}_$][\p{L}\p{N}_$]*$/u)?.[0]
    if (value) return { kind, name: value }
    return
  }
  if (!name)
    name =
      node.namedChildren.find(
        (child) => child?.type === 'simple_identifier' || child?.type === 'type_identifier',
      ) ?? null
  if (name && name.text.length <= 240) return { kind, name: name.text }
}
function byteOffsets(src: string) {
  const offsets = new Uint32Array(src.length + 1)
  let offset = 0,
    i = 0
  for (const c of src) {
    offsets[i] = offset
    offset += Buffer.byteLength(c)
    i += c.length
  }
  offsets[i] = offset
  return offsets
}

export async function analyze(language: string, source: string) {
  const symbols: SymbolHit[] = []
  if (language === 'text') return { symbols, status: 'text' }
  const lang = await grammar(language)
  const parser = new Parser()
  try {
    parser.setLanguage(lang)
    const tree = parser.parse(source, null, {
      progressCallback: (() => {
        const start = Date.now()
        return () => Date.now() - start > 1200
      })(),
    })
    if (!tree) return { symbols, status: 'partial' }
    try {
      const offsets = byteOffsets(source)
      const root = tree.rootNode
      const stack = [{ node: root, owner: '' }]
      while (stack.length && symbols.length < 1500) {
        const { node, owner } = stack.pop()!
        const entry = info(node)
        let nextOwner = owner
        if (entry) {
          const from = node.startPosition,
            to = node.endPosition
          symbols.push({
            ...entry,
            owner,
            line: from.row + 1,
            endLine: Math.max(from.row + 1, to.row + (to.column ? 1 : 0)),
            startByte: offsets[node.startIndex]!,
            endByte: offsets[node.endIndex]!,
          })
          if (entry.kind !== 'call') nextOwner = (owner ? owner + '.' : '') + entry.name
        }
        const kids = node.namedChildren
        for (let i = kids.length - 1; i >= 0; i--) {
          const child = kids[i]
          if (child) stack.push({ node: child, owner: nextOwner })
        }
      }
      return { symbols, status: root.hasError || stack.length ? 'partial' : 'parsed' }
    } finally {
      tree.delete()
    }
  } finally {
    parser.delete()
  }
}

export async function branchFacts(path: string, excerpt: string, line: number) {
  const language = languageFor(path)
  if (language === 'text' || Buffer.byteLength(excerpt) > 2600) return
  const lang = await grammar(language)
  const parser = new Parser()
  try {
    parser.setLanguage(lang)
    const source = language === 'java' ? 'class Review {\n' + excerpt + '\n}' : excerpt
    const tree = parser.parse(source)
    if (!tree) return
    try {
      if (tree.rootNode.hasError) return
      if (['java', 'kotlin', 'python'].includes(language))
        return collectionFlow(tree.rootNode, line - (language === 'java' ? 1 : 0), language)
      return accumulation(tree.rootNode, line)
    } finally {
      tree.delete()
    }
  } finally {
    parser.delete()
  }
}

export { moduleGraph } from './graph'

export { literalDecision } from './literal-decision'
