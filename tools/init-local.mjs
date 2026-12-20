import { statSync, mkdirSync, writeFileSync, existsSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
mkdirSync('.secrets', { recursive: true, mode: 0o700 })
if (process.platform !== 'win32' && (statSync('.secrets').mode & 0o077) !== 0)
  throw Error('请先将 .secrets 目录权限设为 0700')
function create(path, value) {
  if (!existsSync(path)) {
    writeFileSync(path, value, { flag: 'wx', mode: path === '.env' ? 0o600 : 0o644 })
    console.log('已生成 ' + path)
  } else console.log('保留已有 ' + path)
}
create('.secrets/setup-token', randomBytes(32).toString('base64url'))
create('.secrets/ai-key', randomBytes(32).toString('hex'))
create('.env', 'POSTGRES_PASSWORD=' + randomBytes(32).toString('hex') + '\n')
console.log('本地首次初始化请从 .secrets/setup-token 读取凭据。不要上传或提交这些文件。')
