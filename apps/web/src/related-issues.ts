type Item = { number: number; title: string; labels: string[] }
function features(title: string) {
  const text = title
    .normalize('NFKC')
    .toLowerCase()
    .replace(/^\s*\[[^\]]{1,48}\]\s*/, '')
  const result = new Set<string>()
  for (const part of text.match(/[a-z0-9_$]{2,}|[\p{Script=Han}]+/gu) ?? []) {
    if (/[\p{Script=Han}]/u.test(part)) {
      for (let i = 1; i < part.length; i++) result.add(part.slice(i - 1, i + 1))
    } else result.add(part)
  }
  return result
}
export function similarIssues<T extends Item>(item: T, items: T[]) {
  const tokens = features(item.title)
  return items
    .filter((x) => x.number !== item.number)
    .map((other) => {
      const next = features(other.title)
      const common = [...tokens].filter((t) => next.has(t))
      const overlap = (2 * common.length) / (tokens.size + next.size || 1)
      const tags = item.labels.some((l) => other.labels.includes(l))
      return { other, common, score: Math.round(100 * (overlap * 0.95 + (tags ? 0.05 : 0))) }
    })
    .filter((x) => x.score >= 45 && (x.common.length >= 2 || x.score >= 95))
    .sort((a, b) => b.score - a.score || b.other.number - a.other.number)
    .slice(0, 5)
}
