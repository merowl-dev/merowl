import { readFileSync, existsSync } from 'node:fs'
import assert from 'node:assert/strict'
const read = (f) => readFileSync(f, 'utf8').replaceAll('\r\n', '\n')
const nginx = read('deploy/nginx.conf')
assert.match(nginx, /access_log\s+[^;]+\s+merowl_safe;/)
const format = nginx.match(/log_format merowl_safe ([^;]+);/)?.[1] ?? ''
assert.deepEqual(format.match(/\$[a-z_0-9]+/gi), [
  '$time_iso8601',
  '$request_method',
  '$uri',
  '$status',
  '$body_bytes_sent',
])
const direct = read('deploy/webhook-bt-direct.conf')
assert.match(direct, /location = \/api\/v1\/github\/webhook\s*\{/)
assert.match(direct, /if \(\$scheme != https\) \{ return 404; \}/)
assert.match(direct, /if \(\$request_method != POST\) \{ return 404; \}/)
assert.match(direct, /if \(\$request_uri != \/api\/v1\/github\/webhook\) \{ return 404; \}/)
assert.match(direct, /client_max_body_size 256k;/)
assert.match(direct, /proxy_pass http:\/\/127\.0\.0\.1:18081;/)
assert.match(direct, /location \/ \{ return 404; \}/)
for (const header of ['Content-Type', 'X-GitHub-Event', 'X-GitHub-Delivery', 'X-Hub-Signature-256'])
  assert.match(
    direct,
    new RegExp('proxy_set_header ' + header + ' \\$http_' + header.toLowerCase().replaceAll('-', '_') + ';'),
  )
const service = read('deploy/service.sh')
assert.match(service, /export MEROWL_GITHUB_ALLOW_ISSUE_WRITES=0/)
assert.match(service, /MEROWL_GITHUB_WEBHOOK_SECRET_FILE="\$gh\/webhook-secret"/)
assert.match(service, /MEROWL_GITHUB_PRIVATE_KEY_FILE="\$gh\/private-key\.pem"/)
assert.match(service, /MEROWL_AI_ALLOW_REMOTE/)
const restore = read('deploy/restore-user.sh')
for (const pattern of [
  /pg_restore -l/,
  /--no-owner --no-privileges --role=merowl_app --exit-on-error/,
  /DROP DATABASE IF EXISTS/,
  /--rollback/,
]) assert.match(restore, pattern)
const docker = read('Dockerfile').split('RUN pnpm install')[0]
const inputs = docker
  .split('\n')
  .filter((l) => l.startsWith('COPY '))
  .flatMap((l) => l.split(/\s+/).slice(1, -1))
for (const file of [
  'LICENSE',
  'apps',
  'packages',
  'package.json',
  'tsconfig.json',
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
]) {
  assert(inputs.includes(file) && existsSync(file), '构建阶段缺少 ' + file)
}
const notices = {
  'PDFjs-Apache-2.0.txt': 'apps/web/node_modules/pdfjs-dist/LICENSE',
  'PDFjs-cmaps-LICENSE.txt': 'apps/web/node_modules/pdfjs-dist/cmaps/LICENSE',
  'PDFjs-iccs-LICENSE.txt': 'apps/web/node_modules/pdfjs-dist/iccs/LICENSE',
  'PDFjs-standard_fonts-LICENSE_FOXIT.txt': 'apps/web/node_modules/pdfjs-dist/standard_fonts/LICENSE_FOXIT',
  'PDFjs-standard_fonts-LICENSE_LIBERATION.txt':
    'apps/web/node_modules/pdfjs-dist/standard_fonts/LICENSE_LIBERATION',
  'PDFjs-wasm-LICENSE_JBIG2.txt': 'apps/web/node_modules/pdfjs-dist/wasm/LICENSE_JBIG2',
  'PDFjs-wasm-LICENSE_OPENJPEG.txt': 'apps/web/node_modules/pdfjs-dist/wasm/LICENSE_OPENJPEG',
  'PDFjs-wasm-LICENSE_PDFJS_JBIG2.txt': 'apps/web/node_modules/pdfjs-dist/wasm/LICENSE_PDFJS_JBIG2',
  'PDFjs-wasm-LICENSE_PDFJS_OPENJPEG.txt': 'apps/web/node_modules/pdfjs-dist/wasm/LICENSE_PDFJS_OPENJPEG',
  'PDFjs-wasm-LICENSE_PDFJS_QCMS.txt': 'apps/web/node_modules/pdfjs-dist/wasm/LICENSE_PDFJS_QCMS',
  'PDFjs-wasm-LICENSE_QCMS.txt': 'apps/web/node_modules/pdfjs-dist/wasm/LICENSE_QCMS',
  'Vue-MIT.txt': 'apps/web/node_modules/vue/LICENSE',
  'fflate-MIT.txt': 'apps/web/node_modules/fflate/LICENSE',
  'AGPL-3.0-only.txt': 'LICENSE',
  'AuthNexus-MIT.txt': 'apps/web/src/design/LICENSE',
  'OFL-AlbertSans.txt': 'apps/web/src/design/fonts/OFL-AlbertSans.txt',
  'OFL-IBMPlexMono.txt': 'apps/web/src/design/fonts/OFL-IBMPlexMono.txt',
}
for (const [name, path] of Object.entries(notices)) {
  assert.equal(read('apps/web/dist/licenses/' + name), read(path), name + ' 丢失或不匹配')
}
for (const file of ['Merowl.html', 'prototype.html'])
  assert(!existsSync('apps/web/dist/' + file), '正式 Web 混入原型')
for (const app of ['api', 'worker']) assert(existsSync('apps/' + app + '/dist/main.js'))
console.log(`构建输入、服务入口、${Object.keys(notices).length} 份许可及生产页面隔离检查通过`)
