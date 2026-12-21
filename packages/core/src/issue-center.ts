import { botSystem, type Instructions } from './bot'
export function investigationSystem(base: string, bot?: Instructions | null, issue = false) {
  if (!issue) return botSystem(base, bot)
  const fields =
    '{"kind":"question|bug|feature|docs|other|security","priority":"P0至P3","quote":"逐字复制一段关键条件表达式，5至60字符，不要编号或省略号","reply":"给提出者的简短中文答复，说明具体结果和下一步，不含链接、账号或承诺","summary":'
  const task = base.replace('{"summary":', fields)
  return botSystem(
    task +
      ' 逐项代入输入，检查相反分支和最终返回值，独立验证输入对应的实际分支。条件未命中时不得声称执行了该分支。未看到的代码不能断言缺失。规则咨询用 question、P3，summary 写原场景的具体输出和原因，reply 与其一致，counter 写只改变一个条件的反例，禁止把相反行为当成修复目标。必须包含 kind、priority、quote 和 reply。',
    bot,
  )
}
export function triage(question: string, raw: Record<string, unknown>, level: number) {
  const sensitive =
    /漏洞|凭证泄露|密钥泄露|vulnerability|CVE-\d|credential leak|security vulnerability/i.test(question)
  const valid =
    typeof raw.kind === 'string' &&
    ['bug', 'feature', 'question', 'docs', 'security', 'other'].includes(raw.kind)
  const kind = sensitive
    ? 'security'
    : valid
      ? String(raw.kind)
      : /规则咨询|行为咨询|如何处理[？?]|how does/i.test(question)
        ? 'question'
        : /文档|readme|documentation/i.test(question)
          ? 'docs'
          : /建议|需求|feature|希望/i.test(question)
            ? 'feature'
            : /错误|异常|无法|崩溃|失败|bug|crash|error/i.test(question)
              ? 'bug'
              : /如何|怎么|how|\?|？/i.test(question)
                ? 'question'
                : 'other'
  const priority =
    kind === 'security'
      ? 'P1'
      : typeof raw.priority === 'string' && /^P[0-3]$/.test(raw.priority)
        ? raw.priority
        : /数据丢失|服务不可用|宕机|data loss/i.test(question)
          ? 'P1'
          : kind === 'bug'
            ? 'P2'
            : 'P3'
  const labels =
    kind === 'security'
      ? []
      : [
          kind === 'docs'
            ? 'documentation'
            : kind === 'feature'
              ? 'enhancement'
              : kind === 'other'
                ? 'needs-triage'
                : kind,
        ]
  const safe =
    typeof raw.reply === 'string' &&
    raw.reply.trim().length >= 8 &&
    !/https?:|@|`|\x00|gh[pousr]_|github_pat_|sk-|已修复|已发布|保证|-----BEGIN/i.test(raw.reply)
  const reply =
    kind === 'security'
      ? ''
      : level < 2
        ? '感谢反馈。目前还没有足够证据定位原因，请补充复现步骤、使用版本和脱敏后的日志。'
        : safe
          ? String(raw.reply).trim().slice(0, 600)
          : '感谢反馈。我们已找到需要进一步核实的代码路径，仍需复现问题并检查相关测试。'
  return { kind, priority, reply, labels, source: valid && !sensitive ? 'model' : 'rules' }
}
