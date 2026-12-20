/// <reference types="vite/client" />
import { Unzip, UnzipInflate } from 'fflate'

function word(bytes: Uint8Array) {
  const parts: Uint8Array[] = []
  let size = 0,
    done = false
  const zip = new Unzip((file) => {
    if (file.name !== 'word/document.xml') return
    if (done || (file.originalSize ?? 0) > 4000000) throw Error('DOCX_LIMIT')
    file.ondata = (err, data, final) => {
      if (err) throw err
      size += data.length
      if (size > 4000000) throw Error('DOCX_LIMIT')
      parts.push(data)
      done = final
    }
    file.start()
  })
  zip.register(UnzipInflate)
  for (let i = 0; i < bytes.length; i += 4096) zip.push(bytes.subarray(i, i + 4096), i + 4096 >= bytes.length)
  if (!done) throw Error('DOCX_EMPTY')
  const joined = new Uint8Array(size)
  let n = 0
  for (const p of parts) {
    joined.set(p, n)
    n += p.length
  }
  const source = new TextDecoder('utf-8', { fatal: true }).decode(joined)
  if (/<!DOCTYPE|<!ENTITY/i.test(source)) throw Error('DOCX_DTD')
  const xml = new DOMParser().parseFromString(source, 'application/xml')
  if (xml.querySelector('parsererror')) throw Error('DOCX_FORMAT')
  return Array.from(xml.getElementsByTagNameNS('*', 'p'), (p) =>
    Array.from(p.getElementsByTagNameNS('*', 't'), (t) => t.textContent).join(''),
  ).join('\n')
}
async function pdf(bytes: Uint8Array) {
  const [lib, worker] = await Promise.all([
    import('pdfjs-dist'),
    import('pdfjs-dist/build/pdf.worker.min.mjs?url'),
  ])
  lib.GlobalWorkerOptions.workerSrc = worker.default
  const job = lib.getDocument({
    data: bytes,
    useWorkerFetch: false,
    useWasm: false,
    disableFontFace: true,
    stopAtErrors: true,
  })
  try {
    const doc = await job.promise
    if (doc.numPages > 100) throw Error('PDF_LIMIT')
    let result = ''
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i)
      const text = await page.getTextContent()
      for (const x of text.items) if ('str' in x) result += x.str + (x.hasEOL ? '\n' : ' ')
      result += '\n'
      page.cleanup()
      if (result.length > 40000) throw Error('PDF_LIMIT')
    }
    return result
  } finally {
    await job.destroy()
  }
}
export async function parseDocument(file: File) {
  if (!file.size || file.size > 8 * 1024 * 1024 || !/\.(pdf|docx|md|markdown|txt)$/i.test(file.name))
    throw Error('FORMAT')
  const bytes = new Uint8Array(await file.arrayBuffer())
  const text = /\.pdf$/i.test(file.name)
    ? await pdf(bytes)
    : /\.docx$/i.test(file.name)
      ? word(bytes)
      : new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  const body = text.replace(/\r\n?/g, '\n').trim()
  if (body.includes('\0') || body.length < 4 || body.length > 40000) throw Error('TEXT_LIMIT')
  return body
}
