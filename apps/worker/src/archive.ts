import { unzipSync } from 'fflate'
// 归档不写磁盘，不把安装令牌转发到下载主机。
export async function archive(
  url: string,
  name: string,
  sha: string,
  files: { path: string; oid: string }[],
  sizes: Map<string, number>,
  transport: typeof fetch,
) {
  const address = new URL(url)
  if (
    address.origin !== 'https://codeload.github.com' ||
    address.username ||
    address.password ||
    address.pathname.toLowerCase() !== '/' + name.toLowerCase() + '/legacy.zip/' + sha
  )
    throw Error('ARCHIVE_TARGET')
  const response = await transport(address.href, { redirect: 'error', signal: AbortSignal.timeout(35000) })
  if (!response.ok || !response.body) throw Error('ARCHIVE_DOWNLOAD')
  const reader = response.body.getReader(),
    parts: Uint8Array[] = []
  let bytes = 0
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    bytes += value.length
    if (bytes > 32 * 1024 * 1024) {
      await reader.cancel()
      throw Error('ARCHIVE_LIMIT')
    }
    parts.push(value)
  }
  const byPath = new Map(files.map((f) => [f.path, f.oid]))
  const parsed = new Set<string>()
  let size = 0
  const data = unzipSync(Buffer.concat(parts), {
    filter(entry) {
      const path = entry.name.slice(entry.name.indexOf('/') + 1),
        oid = byPath.get(path)
      if (!oid || parsed.has(oid) || entry.originalSize !== sizes.get(oid) || entry.originalSize > 262144)
        return false
      parsed.add(oid)
      size += entry.originalSize
      if (size > 24 * 1024 * 1024) throw Error('ARCHIVE_LIMIT')
      return true
    },
  })
  const result = new Map<string, Buffer>()
  for (const [name, body] of Object.entries(data)) {
    const oid = byPath.get(name.slice(name.indexOf('/') + 1))
    if (oid) result.set(oid, Buffer.from(body))
  }
  return result
}
