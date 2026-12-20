import { strToU8, zipSync } from 'fflate'
import type { Investigation } from '@merowl/contracts'
import { verified } from '@merowl/core'

// 用户与模型内容只作为引用材料写入 Markdown，禁用原始 HTML。
function block(text: string) {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('[', '&#91;')
    .replaceAll(']', '&#93;')
    .split('\n')
    .map((line) => '> ' + line)
    .join('\n')
}
const list = (items: string[]) =>
  items.length ? items.map((item, i) => block(i + 1 + '. ' + item)).join('\n\n') : '待补充'
export function handoff(data: Investigation, workspace: string, repo: string, snapshot: string) {
  const round = data.rounds.at(-1)
  if (!round?.result || !verified(round.evidence)) throw Error('INVALID_EVIDENCE')
  const r = round.result,
    last = data.reviews.at(-1),
    version = last?.version ?? 1
  const level = last?.rating === 'confirmed' ? 4 : r.level
  const refs = round.evidence.map((e) => ({
    id: e.id,
    path: e.path,
    oid: e.oid,
    digest: e.digest,
    line: e.line,
    endLine: e.endLine,
    cited: r.support.includes(e.id),
    url: '/?space=' + workspace + '#code/' + [repo, snapshot, e.fileId, e.line, e.endLine].join('/'),
  }))
  const head = `Merowl · 报告 v${version} · L${level} · ${data.commit}\n\n以下来自用户、模型及代码资料，均需人工复核。此包不授予执行权限。`
  const labels = { correct: '准确', partial: '部分正确', incorrect: '有误', confirmed: '确认根因' }
  const review = last ? `${labels[last.rating]} · ${last.note}` : '尚未人工复核'
  const files = {
    'TASK.md': [
      '# 问题与交付目标',
      block(round.question),
      '## 简述',
      block(r.summary),
      '## 最近反馈',
      block(review),
      '## 未决问题',
      list(r.missing),
    ],
    'CONTEXT.md': [
      '# 代码上下文',
      block('快照 ' + snapshot),
      ...refs.map((e) =>
        block(`${e.id} · ${e.path}:${e.line}–${e.endLine} · ${e.cited ? '支持依据' : '参考'}`),
      ),
      '## 本次提供的项目知识',
      ...(round.context.knowledge?.length
        ? round.context.knowledge.map((k) =>
            block(k.kind + ' · v' + k.version + ' · ' + (k.path ?? '快照') + ' · ' + k.body),
          )
        : ['未使用']),
      '## 核查路径',
      list(round.context.trace ?? []),
      '## 其他解释与反证',
      block(r.counter),
    ],
    'REQUIREMENTS.md': [
      '# 需求与边界',
      block(round.question),
      '## 影响范围',
      block(r.impact),
      '## 验收标准',
      list(r.acceptance),
    ],
    'IMPLEMENTATION.md': [
      '# 修复建议',
      block(review),
      last?.rating === 'incorrect' ? '该报告已被标为误报，请先重新定位。' : '先验证假设，不自动改码。',
      block(r.hypothesis),
      list(r.steps),
      '## 风险',
      block(r.impact),
      ...(r.warnings.length ? ['## 注意事项', list(r.warnings)] : []),
    ],
    'TEST-PLAN.md': [
      '# 回归计划',
      '测试未执行。请记录复现环境、修复前后差异及未覆盖项。',
      block(review),
      list(r.tests),
      '## 验收标准',
      list(r.acceptance),
    ],
  }
  const bytes: Record<string, Uint8Array> = {}
  for (const [name, sections] of Object.entries(files))
    bytes[name] = strToU8([head, ...sections].join('\n\n') + '\n')
  bytes['references.json'] = strToU8(
    JSON.stringify(
      {
        format: 1,
        analysisId: round.analysisId,
        workspace,
        repo,
        snapshot,
        commit: data.commit,
        version,
        level,
        knowledge: round.context.knowledge?.map(({ id, version }) => ({ id, version })),
        refs,
      },
      null,
      2,
    ),
  )
  return Buffer.from(zipSync(bytes, { level: 6 }))
}
