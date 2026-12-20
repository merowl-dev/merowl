import { buildIndex } from './build-index'
type BuildContext = {
  pin: (commit: string) => Promise<void>
  check: () => Promise<boolean>
  previous: () => Promise<Parameters<typeof buildIndex>[1]>
}
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { isAbsolute, join, resolve } from 'node:path'
import { realpath, lstat } from 'node:fs/promises'

import { gitRef, mountKey } from '@merowl/contracts'
const execute = promisify(execFile)

export function manifest(tree: string) {
  const files: { path: string; oid: string }[] = []
  for (const entry of tree.split('\0')) {
    const m = /^100(?:644|755) blob ([a-f0-9]{40,64})\t([^\0]+)$/.exec(entry)
    if (!m) continue // 不跟随符号链接和子模块
    const path = m[2]!
    if (
      /[\\\x00-\x1f\uFFFD]/.test(path) ||
      path
        .split('/')
        .some((p) =>
          /^(?:\.{1,2}|\.git|\.env.*|\.pypirc|\.netrc|\.aws|id_rsa|id_ed25519|\.git-credentials|credentials\.json|\.secrets|\.ssh|\.npmrc|node_modules|dist|build|vendor|coverage|target|.*\.(?:pem|key|p12|pfx))$/i.test(
            p,
          ),
        )
    )
      continue
    files.push({ path, oid: m[1]! })
  }
  return files
}
async function ordinaryDir(path: string) {
  const stat = await lstat(path)
  if (!stat.isDirectory() || stat.isSymbolicLink() || resolve(await realpath(path)) !== resolve(path))
    throw Error('invalid mount')
}
export async function scanLocal(root: string, key: string, ref: string, context?: BuildContext) {
  if (!isAbsolute(root) || !mountKey.safeParse(key).success || !gitRef.safeParse(ref).success)
    return { failure: 'SOURCE_DENIED' }
  const canonical = await realpath(root).catch(() => null)
  if (!canonical) return { failure: 'MOUNT_UNAVAILABLE' }
  const repo = join(canonical, key),
    gitDir = join(repo, '.git')
  try {
    await ordinaryDir(repo)
    for (const dir of ['', 'objects', 'objects/info', 'refs']) await ordinaryDir(join(gitDir, dir))
    for (const f of ['commondir', 'objects/info/alternates', 'objects/info/http-alternates']) {
      try {
        await lstat(join(gitDir, f))
        return { failure: 'SOURCE_DENIED' }
      } catch (err) {
        if (!(err instanceof Error && 'code' in err && err.code === 'ENOENT')) throw err
      }
    }
  } catch {
    return { failure: 'MOUNT_UNAVAILABLE' }
  }
  const flags = [
    '--no-optional-locks',
    '--no-replace-objects',
    '-c',
    'safe.directory=' + repo.replaceAll('\\', '/'),
    '-c',
    'core.fsmonitor=false',
    '--git-dir=' + gitDir,
  ]
  const options = {
    cwd: repo,
    windowsHide: true,
    timeout: 15000,
    maxBuffer: 8 * 1024 * 1024,
    env: {
      PATH: process.env.PATH,
      SystemRoot: process.env.SystemRoot,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_TERMINAL_PROMPT: '0',
      GIT_NO_LAZY_FETCH: '1',
      GIT_ALLOW_PROTOCOL: '',
      LC_ALL: 'C',
    },
  }
  async function git(...args: string[]) {
    return (await execute('git', [...flags, ...args], options)).stdout
  }
  async function read(oids: string[], sizeOnly: boolean) {
    const child = execute(
      'git',
      [...flags, 'cat-file', sizeOnly ? '--batch-check=%(objectsize)' : '--batch'],
      { ...options, encoding: 'buffer' },
    )
    child.child.stdin?.on('error', () => {}).end(oids.join('\n') + '\n')
    return (await child).stdout
  }
  try {
    const commit = (await git('rev-parse', '--verify', '--end-of-options', ref + '^{commit}')).trim()
    if (!/^([0-9a-f]{40}|[0-9a-f]{64})$/.test(commit)) return { failure: 'INVALID_REF' }
    if (context) await context.pin(commit)
    const tree = await git('ls-tree', '-rz', '--full-tree', commit)
    const files = manifest(tree)
    if (!context) return { commit, files }
    const index = await buildIndex(files, await context.previous(), read, context.check)
    const parents = (await git('rev-list', '--parents', '-n', '1', commit)).trim().split(/\s+/).slice(1)
    return { commit, files, index: { ...index, parents } }
  } catch (error) {
    if (error instanceof Error && ['INDEX_LIMIT', 'SOURCE_DENIED'].includes(error.message))
      return { failure: error.message }
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT')
      return { failure: 'GIT_UNAVAILABLE' }
    if (error instanceof Error && 'code' in error && error.code === 128) return { failure: 'INVALID_REF' }
    return { failure: 'INDEX_FAILED' }
  }
}
