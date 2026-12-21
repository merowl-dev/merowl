import { z } from 'zod'
import { gitRef } from './repositories'
export const indexRequest = z.strictObject({
  ref: gitRef,
  includeSource: z.literal(true),
  installation: z.boolean().optional(),
})
export const codeScope = z.object({ workspaceId: z.string().uuid(), repoId: z.string().uuid() })
export const snapshotPath = codeScope.extend({ snapshotId: z.string().uuid() })
export const filePath = snapshotPath.extend({ fileId: z.string().uuid() })
export const findCode = z.strictObject({
  query: z.string().trim().min(1).max(128),
  kind: z.enum(['path', 'symbol', 'call', 'text']),
})
const line = z.number().int().positive()
export const rangeInput = z
  .strictObject({ startLine: line, endLine: line })
  .refine((x) => x.endLine >= x.startLine && x.endLine - x.startLine < 100)
export type IndexStats = {
  added: number
  modified: number
  deleted: number
  reused: number
  computed: number
  skipped: number
}
export type Snapshot = {
  id: string
  commit: string
  ref: string
  indexedAt: string
  version: string
  stats: IndexStats | null
}
export type CodeFile = {
  fileId: string
  path: string
  oid: string
  language: string | null
  status: 'parsed' | 'text' | 'partial' | 'binary' | 'oversize' | 'unsupported' | null
}
export type CodeSymbol = {
  name: string
  kind: string
  line: number
  endLine: number
  startByte: number
  endByte: number
  owner: string
}
export type CodeBody = CodeFile & { content: string | null; symbols: CodeSymbol[] }
export type CodeMatch = { fileId: string; path: string; line: number; endLine: number; preview: string }
export type Evidence = {
  workspaceId: string
  repoId: string
  snapshotId: string
  fileId: string
  commit: string
  path: string
  oid: string
  digest: string
  startLine: number
  endLine: number
  excerpt: string
}
export type IndexHistory = { current: string | null; history: Snapshot[] }
