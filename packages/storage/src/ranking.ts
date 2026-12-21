export type Rule = {
  id: string
  version: number
  kind: 'module' | 'business' | 'architecture' | 'style'
  body: string
  fileId: string | null
  path: string | null
  line: number | null
}
export type Pair = { first: string; second: string; firstVersion: number; secondVersion: number }
type Indexed = Rule & { symbols?: string[]; corrected?: boolean }
const concepts = [
  ['库存', '存货', '存量', 'stock', 'inventory'],
  ['释放', '回补', '归还', '返还', '恢复', 'release', 'restore'],
  ['超时', '逾时', '过期', 'timeout', 'expire', 'expired'],
  ['订单', '订购', 'order', 'orders'],
  ['撤销', '取消', 'cancel', 'cancelled'],
  ['支付', '付款', 'payment', 'pay'],
  ['登录', '登入', 'login', 'signin'],
  ['授权', '权限', 'permission', 'authorize', 'access'],
  ['重试', '重发', 'retry', 'retries'],
  ['幂等', '防重', '去重', '重复', 'idempotent', 'deduplicate'],
  ['限流', '频控', 'throttle', 'ratelimit'],
  ['缓存', 'cache'],
  ['凭证', '密钥', 'secret', 'credential'],
  ['数据库', '持久化', 'database', 'persistence'],
  ['通知', '回调', 'notification', 'webhook', 'callback'],
  ['审核', '审查', '审批', 'review', 'approval'],
  ['异常', '错误', 'error', 'exception'],
  ['退款', '退费', 'refund'],
  ['日志', '记录日志', 'log', 'logging'],
  ['删除', '移除', 'delete', 'remove'],
  ['代码仓库', '仓库', 'repository', 'repo'],
  ['合并', 'merge'],
  ['分支', 'branch'],
  ['测试', 'test', 'tests'],
]
function normalize(s: string) {
  return s.normalize('NFKC').toLowerCase().trim()
}
function words(s: string) {
  const parts = normalize(s.replace(/([a-z])([A-Z])/g, '$1 $2')).match(/[a-z0-9]+|[\p{Script=Han}]+/gu) ?? []
  const tokens = new Set<string>()
  for (const p of parts) {
    tokens.add(p)
    if (/[\p{Script=Han}]/u.test(p)) for (let i = 0; i < p.length - 1; i++) tokens.add(p.slice(i, i + 2))
  }
  return tokens
}
// 领域概念共享维度，未知词保留字词维度。仅在本次授权集合计算 IDF。
function vector(s: string) {
  const features = new Map<string, number>()
  const tokens = words(s)
  for (const t of tokens) features.set(t, 1)
  for (const [i, group] of concepts.entries())
    if (group.some((w) => tokens.has(w) || (/[\p{Script=Han}]/u.test(w) && s.includes(w))))
      features.set('#' + i, 3)
  return features
}
export function rankKnowledge(rows: Indexed[], query: string, file?: string) {
  const q = normalize(query),
    tokens = words(query),
    v = vector(query)
  const vectors = rows.map((r) => vector(r.body))
  const freq = new Map<string, number>()
  for (const row of vectors) for (const term of row.keys()) freq.set(term, (freq.get(term) ?? 0) + 1)
  const weight = (k: string) => 1 + Math.log((rows.length + 1) / ((freq.get(k) ?? 0) + 1))
  const norm = (f: Map<string, number>) =>
    Math.sqrt([...f].reduce((s, [k, n]) => s + (n * weight(k)) ** 2, 0))
  const size = norm(v)
  const results = rows.map((row, i) => {
    const { symbols, corrected, ...rule } = row
    const body = normalize(rule.body),
      path = normalize(rule.path ?? '')
    const values = vectors[i]!
    let dot = 0
    for (const [key, n] of values) dot += n * (v.get(key) ?? 0) * weight(key) ** 2
    const cosine = dot / (norm(values) * size || 1)
    const lex = (q && body.includes(q) ? 20 : 0) + [...tokens].filter((t) => body.includes(t)).length
    const location =
      (file && rule.fileId === file ? 10 : 0) +
      (path && q && path.includes(q) ? 5 : 0) +
      [...tokens].filter((t) => path.includes(t)).length
    const symbol = symbols?.some((s) => s.length >= 2 && q.includes(normalize(s))) ? 1 : 0
    return {
      rule,
      scores: [lex, location, symbol, cosine >= 0.12 ? cosine : 0],
      channels: corrected && (symbol || lex >= 2) ? ['已确认纠正'] : ([] as string[]),
      score: corrected && (symbol || lex >= 2) ? 0.07 : 0,
    }
  })
  const tie = (a: (typeof results)[number], b: (typeof results)[number]) => a.rule.id.localeCompare(b.rule.id)
  for (const [i, name] of ['关键词', '文件', '符号', '概念向量'].entries()) {
    const sorted = results
      .filter((r) => r.scores[i]! > 0)
      .sort((a, b) => b.scores[i]! - a.scores[i]! || tie(a, b))
    for (const [index, r] of sorted.entries()) {
      r.score += 1 / (61 + index)
      r.channels.push(name)
    }
  }
  return results
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score || tie(a, b))
    .map(({ rule, score, channels }) => ({ ...rule, channels, score: Number(score.toFixed(6)) }))
}
function signatures(body: string) {
  const text = normalize(body).replace(/[。！!，,；;\s]+$/g, '')
  const result: { key: string; value: string; reason: string }[] = []
  const modal =
    /不得不|不允许|不应当|不应该|禁止|不可|不得|不能|不应|无需|不必|严禁|必须|务必|应当|应该|允许|需要|可以|须|应|\b(?:must not|must|may not|may|should not|should)\b/g
  const terms = [...text.matchAll(modal)]
  const plain = (s: string) => s.replace(/[\s，,。:：]/g, '')
  if (terms.length === 1 && terms[0]![0] !== '不得不') {
    const key = plain(text.replace(modal, ''))
    if (key.length >= 3)
      result.push({
        key: 'p' + key,
        value: /^(不|禁止|严禁|无需)|not$/.test(terms[0]![0]) ? 'no' : 'yes',
        reason: '相同语境下的要求方向相反',
      })
  }
  const numeric = /\d+(?:\.\d+)?(?=\s*(?:次|秒|分钟|小时|天|个|条|毫秒|ms\b|days?\b|seconds?\b|%))/g
  const counts = text.match(numeric)
  if (counts?.length === 1)
    result.push({
      key: 'n' + plain(text.replace(numeric, '#')),
      value: String(Number(counts[0])),
      reason: '同一条件下的数值不同',
    })
  return result
}
export function conflicts(rows: Rule[], decisions: Pair[]) {
  const key = (d: Pair) => [d.first, d.firstVersion, d.second, d.secondVersion].join(':')
  const resolved = new Set(decisions.map(key))
  const groups = new Map<string, Map<string, Rule[]>>()
  const pairs: (Pair & { reason: string })[] = []
  for (const r of [...rows].sort((a, b) => (a.id < b.id ? -1 : 1))) {
    for (const s of signatures(r.body)) {
      const group = groups.get(s.key) ?? new Map<string, Rule[]>()
      for (const [value, others] of group)
        if (value !== s.value)
          for (const other of others) {
            const pair = {
              first: other.id,
              second: r.id,
              firstVersion: other.version,
              secondVersion: r.version,
              reason: s.reason,
            }
            if (!resolved.has(key(pair))) pairs.push(pair)
          }
      const same = group.get(s.value) ?? []
      same.push(r)
      group.set(s.value, same)
      groups.set(s.key, group)
    }
  }
  return pairs
}
