// 独立临时仓库，仅使用合成内容，避免读取宿主项目。
const { execFileSync } = require('node:child_process')
const { join } = require('node:path')
const { mkdirSync, writeFileSync } = require('node:fs')
module.exports = function createFixture(root) {
  const cwd = join(root, 'merowl-demo')
  mkdirSync(cwd, { recursive: false })
  function git(args, input) {
    return execFileSync('git', args, {
      cwd,
      windowsHide: true,
      input,
      encoding: 'utf8',
      env: {
        PATH: process.env.PATH,
        SystemRoot: process.env.SystemRoot,
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_CONFIG_GLOBAL: '/dev/null',
      },
    }).trim()
  }
  git(['init', '-q', '--initial-branch=main'])
  const contents = {
    'README.md': 'demo',
    'src/main.ts': 'export {}',
    '.env': 'ignored',
    'dist/vendor.js': 'ignored',
    alias: 'README.md',
  }
  const entries = Object.entries(contents)
    .map(
      ([path, value]) =>
        'M ' +
        (path === 'alias' ? '120000' : '100644') +
        ' inline ' +
        path +
        '\ndata ' +
        Buffer.byteLength(value) +
        '\n' +
        value +
        '\n',
    )
    .join('')
  git(
    ['fast-import', '--quiet'],
    'commit refs/heads/main\ncommitter Demo <test@example.org> 1700000000 +0000\ndata 4\ndemo\n' +
      entries +
      '\n',
  )
  writeFileSync(join(cwd, 'README.md'), 'uncommitted')
  writeFileSync(join(cwd, 'local-only.ts'), 'not committed')
  return git(['rev-parse', 'HEAD'])
}
