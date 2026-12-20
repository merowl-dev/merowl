// 部署者只授权空间与标识。绝对路径仅可由 Worker 读取。
import { githubRepositories } from './github'
export function localMounts(workspace: string, configuration = process.env.MEROWL_MOUNTS): string[] {
  if (!configuration) return []
  const entries: unknown = JSON.parse(configuration)
  if (!entries || typeof entries !== 'object' || Array.isArray(entries)) return []
  return Object.entries(entries)
    .filter(([key, owner]) => owner === workspace && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(key))
    .map(([key]) => key)
}
export function allowedMounts(workspace: string, configuration = process.env.MEROWL_MOUNTS) {
  return [...localMounts(workspace, configuration), ...githubRepositories(workspace).map((r) => r.mountKey)]
}
