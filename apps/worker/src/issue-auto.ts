import { approved } from '@merowl/ai'
import { intelligenceStore, RepositoryError } from '@merowl/storage'
import type { Pool } from 'pg'
import { allowedMounts, triage, keywords, evidence, phaseQuote, totalLimit } from '@merowl/core'
import { botConfig } from '@merowl/contracts'
import { z } from 'zod'
export function startIssueAutomation(pool: Pool) {
  const ai = intelligenceStore(pool, RepositoryError)
  async function tick() {
    const job = (
      await pool.query(
        `UPDATE issue_auto SET status='stopped' WHERE id=(SELECT id FROM issue_auto WHERE status='queued' ORDER BY created_at LIMIT 1 FOR UPDATE SKIP LOCKED) RETURNING *`,
      )
    ).rows[0]
    if (!job) return
    try {
      const source = (
        await pool.query(
          `SELECT b.config,r.current_snapshot_id,i.title,i.body,i.updated_at FROM bots b JOIN bot_repositories a ON a.bot_id=b.id AND a.workspace_id=b.workspace_id JOIN repositories r ON r.id=a.repo_id AND r.workspace_id=a.workspace_id JOIN github_issues i ON i.repo_id=r.id AND i.workspace_id=r.workspace_id
 WHERE b.workspace_id=$1 AND b.id=$2 AND b.version=$3 AND r.id=$4 AND i.number=$5 AND i.state='open' AND i.updated_at=$6`,
          [job.workspace_id, job.bot_id, job.version, job.repo_id, job.number, job.issue_time],
        )
      ).rows[0]
      if (!source) return
      const bot = botConfig.parse({ ...z.record(z.string(), z.unknown()).parse(source.config), repoIds: [] })
      if (bot.mode !== 'auto' || !bot.enabled || !bot.permissions.analysis || !bot.rules.autoIssue) return
      const question = ('#' + job.number + ' ' + source.title + '\n' + source.body).slice(0, 800)
      if (triage(source.title + '\n' + source.body, {}, 0).kind === 'security') return
      const scope = {
        workspaceId: job.workspace_id,
        userId: job.actor_id,
        repoId: job.repo_id,
        snapshotId: source.current_snapshot_id,
        keys: allowedMounts(job.workspace_id),
      }
      const input = {
        bot: { id: job.bot_id, version: job.version },
        issue: { number: job.number, updatedAt: source.updated_at.toISOString(), grantId: job.grant_id },
        modelId: bot.modelId,
        question,
        useKnowledge: bot.permissions.knowledge,
        automatic: true,
      }
      const row = await ai.preview(scope, input, keywords(question), (m, rows, knowledge, reviewer) => {
        if (!approved(m.endpoint).local) throw Error('LOCAL_ONLY')
        if (reviewer && !approved(reviewer.endpoint).local) throw Error('LOCAL_ONLY')
        const items = evidence(rows)
        for (;;) {
          try {
            const q = phaseQuote('plan', question, items, m, undefined, knowledge)
            const limitRates =
              reviewer && reviewer.input !== undefined && reviewer.output !== undefined
                ? { input: reviewer.input, output: reviewer.output }
                : m
            return {
              ...q,
              context: {
                knowledge,
                automatic: true,
                model: m.model,
                endpoint: m.endpoint,
                limit: totalLimit(q.reserved, limitRates),
              },
            }
          } catch (e) {
            if (items.length > 1) items.pop()
            else if (knowledge.length) knowledge.pop()
            else throw e
          }
        }
      })
      await ai.approve(scope, row.id, row.id, (url) => approved(url).local, row.analysisId)
      await pool.query("UPDATE issue_auto SET status='started',analysis_id=$2 WHERE id=$1", [
        job.id,
        row.analysisId,
      ])
    } catch {
      console.warn('自动排查已停止，请核对授权、配置、版本及预算')
    }
  }
  let pending: Promise<void> | undefined
  const timer = setInterval(() => {
    if (!pending && process.env.MEROWL_GITHUB_AUTO_ANALYZE === '1')
      pending = tick()
        .catch(() => console.error('自动分析队列暂不可用'))
        .finally(() => (pending = undefined))
  }, 2200)
  return async () => {
    clearInterval(timer)
    await pending
  }
}
