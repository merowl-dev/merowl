import { investigate, recheck, needsRefinement } from './investigate'
import { repositoryStore } from '@merowl/storage'
import {
  investigationSystem,
  knowledgeAnswer,
  knowledgePrompt,
  knowledgeSystem,
  extractSystem,
  candidates,
  analysisPrompt,
  instructions,
  outputLimit,
  readPlan,
  report,
  keywords,
} from '@merowl/core'
import { literalDecision } from '@merowl/analysis'
import { flowFor } from './review-flow'
import { Queue, Worker, type ConnectionOptions } from 'bullmq'
import { intelligenceStore, RepositoryError } from '@merowl/storage'
import { approved, gateway, unseal } from '@merowl/ai'
import { allowedMounts, citations, cost, prompt, evidenceDigest, systemPrompt, maxOutput } from '@merowl/core'
import { z } from 'zod'
import type { Pool } from 'pg'

export function startQuestions(pool: Pool, connection: ConnectionOptions) {
  const store = intelligenceStore(pool, RepositoryError)
  const source = repositoryStore(pool).code
  const queue = new Queue('merowl-questions-v1', { connection })
  const problem = () => console.error('问答队列暂不可用')
  const worker = new Worker(
    queue.name,
    async (job) => {
      const id = z.string().uuid().parse(job.data.taskId)
      let config
      try {
        config = await store.claim(
          id,
          allowedMounts,
          (r) => !!approved(r.endpoint) && r.evidence.every((item) => evidenceDigest(item) === item.digest),
        )
      } catch {
        await store.finish(id, { input: null, output: null, cost: '0', failure: 'CHECK_FAILED' }, 'reserved')
        return
      }
      if (!config) return
      let sent = false
      try {
        const key = config.secret
          ? await unseal(config.secret, config.workspaceId + ':' + (config.credentialId ?? config.modelId))
          : undefined
        const client = gateway(config.endpoint, key)
        const phase = config.phase
        const mode = config.context?.mode
        const knowledge = config.context?.knowledge ?? []
        if (phase || mode) await recheck(source, config, store)
        const content = phase
          ? analysisPrompt(config.question, config.evidence, config.context?.plan, config.context?.knowledge)
          : mode
            ? knowledgePrompt(config.question, config.evidence, knowledge)
            : prompt(config.question, config.evidence)
        sent = true
        const result = await client.complete(
          config.model,
          investigationSystem(
            phase
              ? instructions[phase]
              : mode === 'extract'
                ? extractSystem
                : mode
                  ? knowledgeSystem
                  : systemPrompt,
            config.bot,
            phase === 'report' && config.issueTask,
          ),
          content,
          phase ? outputLimit[phase] : maxOutput,
          !!phase || mode === 'extract',
        )
        const free = Number(config.input) === 0 && Number(config.output) === 0
        const charged =
          result.input !== null && result.output !== null
            ? cost(result.input, result.output, config)
            : free
              ? '0'
              : null
        const bill = { input: result.input, output: result.output, cost: charged }
        if (!result.text) {
          await store.finish(id, { ...bill, failure: 'OUTPUT_INCOMPLETE' }, 'sending')
          return
        }
        if (!phase && mode) {
          try {
            await recheck(source, config, store)
          } catch {
            await store.finish(id, { ...bill, failure: 'CHECK_FAILED' }, 'sending')
            return
          }
          if (mode === 'extract') {
            const drafts = candidates(result.text, config.evidence)
            await store.finish(
              id,
              {
                ...bill,
                result: { drafts },
                citations: [...new Set(drafts.map((d) => d.source))],
                answer: drafts.length
                  ? '提取了 ' + drafts.length + ' 条候选，请核对来源后确认。'
                  : '未获得可核对的候选，请调整选段或检查模型格式。',
              },
              'sending',
            )
          } else
            await store.finish(
              id,
              { ...bill, ...knowledgeAnswer(result.text, config.evidence, knowledge) },
              'sending',
            )
          return
        }
        if (!phase) {
          await store.finish(id, { ...bill, ...citations(result.text, config.evidence) }, 'sending')
          return
        }
        try {
          const complete = await recheck(source, config, store)
          if (phase === 'plan' || phase === 'refine') {
            const plan = readPlan(result.text, keywords(config.question)[0] ?? '')
            const next = await investigate(
              source,
              config,
              plan,
              needsRefinement(
                phase,
                !!config.context?.adaptive && !!config.issueTask && free,
                complete.size,
                config.evidence.length > 0,
              ),
            )
            await store.finish(id, { ...bill, answer: plan.hypothesis, next }, 'sending')
            // 仅针对明确授权的本机模型自动继续，审批失败时留下可审阅的报价。
            if (
              charged !== null &&
              config.context?.automatic &&
              approved(config.endpoint).local &&
              config.analysisId
            ) {
              await store
                .approve(config.scope, next.id, next.id, (url) => approved(url).local, config.analysisId)
                .catch(() => undefined)
            }
          } else {
            const primary = config.evidence[0]
            const facts =
              config.issueTask && primary && complete.has(primary.id) ? await flowFor(primary) : undefined
            const expected =
              facts && primary
                ? literalDecision(primary.excerpt, primary.line, config.question, facts)
                : undefined
            const structured = report(
              result.text,
              config.evidence,
              config.issueTask ? config.question : undefined,
              complete,
              expected && primary ? { id: primary.id, value: expected } : undefined,
            )
            const ref = config.evidence.find((e) => e.id === structured.anchor?.id)
            const control =
              config.issueTask && ref ? (ref === primary ? facts : await flowFor(ref)) : undefined
            if (
              control &&
              structured.anchor &&
              control.branches.includes(structured.anchor.line) &&
              structured.triage?.kind === 'question'
            ) {
              structured.hypothesis = control.fact
              structured.counter =
                '对照条件：所有追加条件都为假且列表初始为空时，' +
                control.decision +
                ' 为 true；任意一项追加原因时为 false。'
              structured.impact = '判定取决于是否有拒绝原因，原因顺序可能变化。'
              if (
                !/https?:|@|gh[pousr]_|github_pat_|sk-|已修复|已发布|保证|-----BEGIN|<|!\[/i.test(
                  structured.summary,
                )
              ) {
                structured.triage.reply =
                  structured.summary + ' 在各条件结果不变时，调整追加顺序不会改变最终判定。'
              }
            }
            await store.finish(
              id,
              {
                ...bill,
                answer: structured.summary,
                citations: structured.support,
                result: structured,
                questions: structured.warnings.length ? [] : structured.missing.slice(0, 3),
              },
              'sending',
            )
          }
        } catch {
          await store.finish(id, { ...bill, failure: 'REVIEW_REQUIRED' }, 'sending')
        }
      } catch {
        await store.finish(
          id,
          {
            input: null,
            output: null,
            cost: sent ? null : '0',
            failure: sent ? 'PROVIDER_UNKNOWN' : 'MODEL_CONFIG',
          },
          'sending',
        )
      }
    },
    { connection, concurrency: 1 },
  )
  worker.on('error', problem)
  queue.on('error', problem)
  worker.on('failed', problem)
  let polling = false
  const timer = setInterval(async () => {
    if (polling) return
    polling = true
    try {
      for (const row of await store.expired())
        await store.finish(
          row.id,
          {
            input: null,
            output: null,
            cost: row.status === 'reserved' ? '0' : null,
            failure: row.status === 'reserved' ? 'EXPIRED' : 'PROVIDER_UNKNOWN',
          },
          row.status,
        )
      for (const row of await store.next())
        await queue.add('ask', { taskId: row.id }, { removeOnComplete: 100, removeOnFail: 100 })
    } catch {
      problem()
    } finally {
      polling = false
    }
  }, 2000)
  return async () => {
    clearInterval(timer)
    await worker.close()
    await queue.close()
  }
}
