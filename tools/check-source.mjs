import { execFileSync } from 'node:child_process'
import { readFileSync, lstatSync, existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const localPath =
  /(?:^|\/)(?:\.git|\.env(?!\.example$)(?:\..*)?|\.local|\.secrets|\.idea|\.vscode|\.pnpm-store|\.playwright-mcp|\.cache|node_modules|dist|coverage|playwright-report|test-results|pgdata|redisdata|__pycache__|\.aws|\.ssh)(?:\/|$)|(?:^|\/)(?:\.npmrc|\.netrc|\.git-credentials|\.DS_Store|Thumbs\.db|id_(?:rsa|ed25519)|credentials\.json|setup-token|ai-key|login\.txt|dump\.rdb)$|\.(?:log|pem|key|p12|pfx|jks|kdbx|sqlite3?|db|rdb|aof|dump|bak|tmp|tsbuildinfo|pyc|zip|tgz|tar|gz|7z|patch|diff)$/i
const signatures = [
  ['私钥正文', /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----\s+[A-Za-z0-9+\/=]{12,}/],
  [
    '服务令牌',
    /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[\w]{30,}|sk-[A-Za-z0-9_-]{20,}|(?:AKIA|ASIA)[A-Z0-9]{16}|xox[baprs]-[\w-]{16,})\b/,
  ],
  ['连接凭证', /(?:https?|postgres(?:ql)?|rediss?):\/\/[^/\s:@]+:[^/\s@]+@/i],
  [
    '认证字段',
    /\bbearer\s+[A-Za-z0-9._~+/-]{20,}|eyJ[A-Za-z0-9_-]{12,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{10,}/i,
  ],
  [
    '固定凭据',
    /(?:(?<!new-)(?<!current-)password|api[_-]?key|client[_-]?secret|token|secret)["']?\s*[:=]\s*["'][A-Za-z0-9_+/.=@!~-]{12,}["']/i,
  ],
  ['个人目录', /(?:[A-Za-z]:[\\/]+Users[\\/]|\/Users\/|\/home\/)[a-z0-9._-]+[\\/]/i],
]
export function inspect(path, bytes) {
  if (localPath.test(path)) return ['本地或敏感路径']
  if (bytes.length > 2 * 1024 * 1024) return ['超过 2 MiB，需复核']
  if (
    bytes.subarray(0, 4).toString() === 'wOF2' &&
    /^apps\/web\/src\/design\/fonts\/[\w.-]+\.woff2$/.test(path)
  )
    return []
  if (bytes.includes(0)) return ['未批准的二进制文件']
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  const errors = []
  for (const [label, re] of signatures) {
    const hit = re.exec(text)
    if (hit) errors.push(label + '，第 ' + text.slice(0, hit.index).split('\n').length + ' 行')
  }
  return errors
}
function main() {
  const staged = process.argv.includes('--staged')
  const names = execFileSync('git', [
    'ls-files',
    '-z',
    '--cached',
    ...(staged ? [] : ['--others', '--exclude-standard']),
  ])
    .toString()
    .split('\0')
    .filter(Boolean)
  let failed = 0
  const report = (path, reason) => {
    console.error(path, reason)
    failed++
  }
  for (const path of names) {
    if (!staged && !existsSync(path)) {
      report(path, '工作树文件缺失，请核对删除操作')
      continue
    }
    if (localPath.test(path)) {
      report(path, '本地或敏感路径')
      continue
    }
    try {
      if (!staged && !lstatSync(path).isFile()) {
        report(path, '非常规文件')
        continue
      }
      const bytes = staged
        ? execFileSync('git', ['show', ':' + path], {
            maxBuffer: 3 * 1024 * 1024,
            stdio: ['ignore', 'pipe', 'pipe'],
          })
        : readFileSync(path)
      for (const reason of inspect(path, bytes)) report(path, reason)
    } catch {
      report(path, '读取或编码校验失败')
    }
  }
  console.log((staged ? '索引' : '工作区') + '扫描 ' + names.length + ' 个路径，' + failed + ' 项待复核')
  if (failed) process.exitCode = 1
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) main()
