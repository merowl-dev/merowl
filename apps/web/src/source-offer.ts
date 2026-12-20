// 只在部署者提供了与运行版本匹配的公开 HTTPS 源码地址时展示。
export function sourceOffer(value: unknown): string | undefined {
  if (typeof value !== 'string' || !value.trim()) return
  const url = new URL(value)
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash)
    throw new Error('VITE_MEROWL_SOURCE_URL 必须是无凭证及查询参数的 HTTPS 地址')
  return url.href
}
