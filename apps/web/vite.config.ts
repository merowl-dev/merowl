import { sourceOffer } from './src/source-offer'
import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

export default defineConfig({
  plugins: [
    vue(),
    {
      name: 'merowl-licenses',
      configResolved(config) {
        sourceOffer(config.env.VITE_MEROWL_SOURCE_URL)
      },
      generateBundle() {
        for (const [fileName, path] of Object.entries({
          'PDFjs-Apache-2.0.txt': 'node_modules/pdfjs-dist/LICENSE',
          'PDFjs-cmaps-LICENSE.txt': 'node_modules/pdfjs-dist/cmaps/LICENSE',
          'PDFjs-iccs-LICENSE.txt': 'node_modules/pdfjs-dist/iccs/LICENSE',
          'PDFjs-standard_fonts-LICENSE_FOXIT.txt': 'node_modules/pdfjs-dist/standard_fonts/LICENSE_FOXIT',
          'PDFjs-standard_fonts-LICENSE_LIBERATION.txt':
            'node_modules/pdfjs-dist/standard_fonts/LICENSE_LIBERATION',
          'PDFjs-wasm-LICENSE_JBIG2.txt': 'node_modules/pdfjs-dist/wasm/LICENSE_JBIG2',
          'PDFjs-wasm-LICENSE_OPENJPEG.txt': 'node_modules/pdfjs-dist/wasm/LICENSE_OPENJPEG',
          'PDFjs-wasm-LICENSE_PDFJS_JBIG2.txt': 'node_modules/pdfjs-dist/wasm/LICENSE_PDFJS_JBIG2',
          'PDFjs-wasm-LICENSE_PDFJS_OPENJPEG.txt': 'node_modules/pdfjs-dist/wasm/LICENSE_PDFJS_OPENJPEG',
          'PDFjs-wasm-LICENSE_PDFJS_QCMS.txt': 'node_modules/pdfjs-dist/wasm/LICENSE_PDFJS_QCMS',
          'PDFjs-wasm-LICENSE_QCMS.txt': 'node_modules/pdfjs-dist/wasm/LICENSE_QCMS',
          'Vue-MIT.txt': 'node_modules/vue/LICENSE',
          'fflate-MIT.txt': 'node_modules/fflate/LICENSE',
          'AGPL-3.0-only.txt': '../../LICENSE',
          'AuthNexus-MIT.txt': 'src/design/LICENSE',
          'OFL-AlbertSans.txt': 'src/design/fonts/OFL-AlbertSans.txt',
          'OFL-IBMPlexMono.txt': 'src/design/fonts/OFL-IBMPlexMono.txt',
        })) {
          this.emitFile({
            type: 'asset',
            fileName: 'licenses/' + fileName,
            source: readFileSync(resolve(path)),
          })
        }
      },
    },
  ],
  server: {
    port: 5173,
    strictPort: true,
    proxy: { '/api': 'http://127.0.0.1:3000' },
  },
})
