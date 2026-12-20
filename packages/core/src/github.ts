import { createHash } from 'node:crypto'
export type Remote = { fullName: string; remoteId: string; mountKey: string }
export function githubRepositories(space: string, config = process.env.MEROWL_GITHUB_REPOSITORIES): Remote[] {
  if (!config) return []
  const data: unknown = JSON.parse(config)
  if (!Array.isArray(data)) return []
  const result: Remote[] = []
  for (const row of data as unknown[]) {
    if (
      !row ||
      typeof row !== 'object' ||
      !('workspaceId' in row) ||
      row.workspaceId !== space ||
      !('fullName' in row) ||
      !('remoteId' in row)
    )
      continue
    const { fullName, remoteId } = row
    if (
      typeof fullName !== 'string' ||
      typeof remoteId !== 'string' ||
      !/^\d{1,15}$/.test(remoteId) ||
      !/^[a-z0-9-]{1,39}\/[\w.-]{1,100}$/i.test(fullName) ||
      ['.', '..'].includes(fullName.split('/')[1] ?? '')
    )
      continue
    const name = fullName.toLowerCase()
    result.push({
      fullName: name,
      remoteId,
      mountKey: 'gh-' + remoteId + '-' + createHash('sha256').update(name).digest('hex').slice(0, 12),
    })
  }
  return result
}
