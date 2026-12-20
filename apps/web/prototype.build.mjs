// 打包成独立 HTML，避免 file:// 模块加载和跨域请求。
import { build } from 'vite'
import vue from '@vitejs/plugin-vue'
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { resolve } from 'node:path'
const result = await build({
  configFile: false,
  publicDir: false,
  plugins: [vue()],
  build: {
    write: false,
    assetsInlineLimit: 1000000,
    cssCodeSplit: false,
    rollupOptions: { input: resolve('src/prototype/main.ts'), output: { inlineDynamicImports: true } },
  },
})
const js = result.output.find((x) => x.type === 'chunk').code
const css = result.output.find((x) => x.fileName.endsWith('.css')).source
const notices = await Promise.all(
  [
    '../../LICENSE',
    'node_modules/vue/LICENSE',
    'src/design/LICENSE',
    'src/design/fonts/OFL-AlbertSans.txt',
    'src/design/fonts/OFL-IBMPlexMono.txt',
  ].map((path) => readFile(path, 'utf8')),
)
const html = (await readFile('prototype.html', 'utf8'))
  .replace('</head>', () => '<style>' + css + '</style></head>')
  .replace(
    '<script type="module" src="/src/prototype/main.ts"></script>',
    () => '<script>' + js.replaceAll(/<\/script/gi, '<\\/script') + '</script>',
  )
  .replace(
    '</body>',
    () =>
      '<template id="licenses">' +
      notices.join('\n').replaceAll('&', '&amp;').replaceAll('<', '&lt;') +
      '</template></body>',
  )
if (!process.argv.includes('--check')) {
  await mkdir('dist', { recursive: true })
  await writeFile('dist/Merowl.html', html)
}
