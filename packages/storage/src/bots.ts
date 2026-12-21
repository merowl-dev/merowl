import type { PoolClient } from 'pg'
import { botOps } from './bot-ops'
import { policyLock } from './policy'
import type { Snapshot } from './intelligence'
type Actor = Pick<Snapshot, 'workspaceId' | 'userId'>
type Member = Actor & { keys: string[] }
type Failure = new (status: number, code: string) => Error
type Input = {
  name: string
  avatar: string
  role: string
  duties: string
  prompt: string
  tone: string
  mode: string
  enabled: boolean
  modelId: string
  budget: number
  repoIds: string[]
  permissions: {
    ask: boolean
    analysis: boolean
    knowledge: boolean
    remote: boolean
    comment: boolean
    label: boolean
  }
}
export type Ref = { id: string; version: number }
export type BotStamp = Ref & Pick<Input, 'name' | 'role' | 'duties' | 'prompt' | 'tone' | 'mode'>
const totals = `SELECT coalesce(sum(cost) FILTER(WHERE status='settled'),0) AS used,
 coalesce(sum(held) FILTER(WHERE status IN ('reserved','sending','unknown')),0) AS held,
 count(*) FILTER(WHERE sent_at IS NOT NULL)::int AS calls FROM ai_attempts WHERE workspace_id=b.workspace_id AND bot_id=b.id`
export async function checkRobot(
  c: PoolClient,
  s: Snapshot,
  ref: Ref,
  task: string,
  modelId: string,
  endpoint: string,
  knowledge: boolean,
  automatic: boolean,
  Fail: Failure,
): Promise<BotStamp> {
  const b = (
    await c.query<{ config: Input; name: string; version: number; model_id: string; enabled: boolean }>(
      `SELECT b.config,b.name,b.version,b.model_id,b.enabled FROM bots b JOIN bot_repositories r ON r.workspace_id=b.workspace_id AND r.bot_id=b.id WHERE b.workspace_id=$1 AND b.id=$2 AND r.repo_id=$3`,
      [s.workspaceId, ref.id, s.repoId],
    )
  ).rows[0]
  if (!b || !b.enabled || b.version !== ref.version || b.model_id !== modelId)
    throw new Fail(409, 'BOT_CHANGED')
  const { permissions: p, role, duties, tone, prompt, mode } = b.config
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(new URL(endpoint).hostname)
  if (
    !(task === 'ask' ? p.ask : (task === 'analysis' || task === 'issue') && p.analysis) ||
    (knowledge && !p.knowledge) ||
    (!local && !p.remote) ||
    (automatic && (mode !== 'auto' || !local))
  )
    throw new Fail(403, 'BOT_DENIED')
  return { id: ref.id, name: b.name, version: b.version, role, duties, tone, prompt, mode }
}
export async function checkBotBudget(
  c: PoolClient,
  workspace: string,
  id: string,
  Fail: Failure,
  editing = false,
) {
  const over = await c.query(
    `SELECT 1 FROM bots b CROSS JOIN LATERAL (${totals}) u WHERE b.workspace_id=$1 AND b.id=$2 AND u.used+u.held>b.budget`,
    [workspace, id],
  )
  if (over.rowCount) throw new Fail(editing ? 409 : 429, editing ? 'BUDGET_CHANGED' : 'BUDGET_EXHAUSTED')
}
type Deps = {
  tx: <T>(fn: (c: PoolClient) => Promise<T>) => Promise<T>
  guard: (c: PoolClient, s: Actor) => Promise<void>
  log: (c: PoolClient, s: Actor, op: string, id: string) => Promise<void>
  Fail: Failure
}
export function robots({ tx, guard, log, Fail }: Deps) {
  return {
    ...botOps({ tx, guard, log, Fail }),
    async robots(s: Member) {
      return tx(async (c) => {
        await guard(c, s)
        const result = await c.query<{
          config: Input
          id: string
          version: number
          repoIds: string[]
          used: string
          held: string
          calls: number
          updatedAt: string
        }>(
          `SELECT b.id,b.version,b.config,b.updated_at AS "updatedAt",u.*,
 ARRAY(SELECT r.id FROM bot_repositories a JOIN repositories r ON (r.workspace_id,r.id)=(a.workspace_id,a.repo_id) WHERE a.workspace_id=b.workspace_id AND a.bot_id=b.id AND r.status='active' AND r.mount_key=ANY($2::text[]) ORDER BY r.id) AS "repoIds"
 FROM bots b CROSS JOIN LATERAL (${totals}) u WHERE b.workspace_id=$1 ORDER BY b.updated_at DESC,b.id`,
          [s.workspaceId, s.keys],
        )
        return result.rows.map(({ config, ...meta }) => ({ ...config, ...meta }))
      })
    },
    async botHistory(s: Member, id: string) {
      return tx(async (c) => {
        await guard(c, s)
        return (
          await c.query(
            `SELECT version,created_at AS "updatedAt",config->>'role' AS role,config->>'prompt' AS prompt,config->>'tone' AS tone,config->>'duties' AS duties FROM bot_revisions WHERE workspace_id=$1 AND bot_id=$2 ORDER BY version DESC LIMIT 30`,
            [s.workspaceId, id],
          )
        ).rows
      })
    },
    async saveRobot(s: Member, input: Input, allowed: (url: string) => boolean, ref?: Ref) {
      try {
        return await tx(async (c) => {
          await guard(c, s)
          await policyLock(c, s.workspaceId)
          const { repoIds, ...config } = input
          const repos = await c.query(
            "SELECT id FROM repositories WHERE workspace_id=$1 AND id=ANY($2::uuid[]) AND status='active' AND mount_key=ANY($3::text[]) FOR SHARE",
            [s.workspaceId, repoIds, s.keys],
          )
          if (repos.rowCount !== repoIds.length) throw new Fail(404, 'NOT_FOUND')
          if (ref) {
            const old = await c.query(
              'SELECT 1 FROM bots WHERE workspace_id=$1 AND id=$2 AND version=$3 FOR UPDATE',
              [s.workspaceId, ref.id, ref.version],
            )
            if (!old.rowCount) throw new Fail(409, 'VERSION_MISMATCH')
          }
          if (
            input.mode !== 'observe' &&
            (!ref ||
              (
                await c.query(
                  'SELECT 1 FROM unnest($3::uuid[]) x WHERE NOT EXISTS(SELECT 1 FROM bot_repositories WHERE workspace_id=$1 AND bot_id=$2 AND repo_id=x)',
                  [s.workspaceId, ref.id, repoIds],
                )
              ).rowCount)
          )
            throw new Fail(422, 'BOT_OBSERVE_FIRST')
          const model = (
            await c.query<{ endpoint: string; usable: boolean }>(
              `SELECT m.endpoint,m.enabled AND m.deleted_at IS NULL AND coalesce(k.enabled,true) AS usable FROM ai_models m LEFT JOIN ai_credentials k ON k.workspace_id=m.workspace_id AND k.id=m.credential_id WHERE m.workspace_id=$1 AND m.id=$2`,
              [s.workspaceId, input.modelId],
            )
          ).rows[0]
          if (!model || ((input.enabled || !ref) && (!model.usable || !allowed(model.endpoint))))
            throw new Fail(409, 'MODEL_DISABLED')
          if (
            (
              await c.query(
                'SELECT 1 FROM bot_repositories WHERE workspace_id=$1 AND repo_id=ANY($2::uuid[]) AND bot_id IS DISTINCT FROM $3',
                [s.workspaceId, repoIds, ref?.id],
              )
            ).rowCount
          )
            throw new Fail(409, 'BOT_BOUND')
          const args = [
            s.workspaceId,
            input.name,
            input.modelId,
            input.budget,
            input.enabled,
            JSON.stringify(config),
          ]
          const b = (
            await c.query<Ref>(
              ref
                ? 'UPDATE bots SET name=$2,model_id=$3,budget=$4,enabled=$5,config=$6,version=version+1,updated_at=now() WHERE workspace_id=$1 AND id=$7 RETURNING id,version'
                : 'INSERT INTO bots(workspace_id,name,model_id,budget,enabled,config) VALUES($1,$2,$3,$4,$5,$6) RETURNING id,version',
              ref ? [...args, ref.id] : args,
            )
          ).rows[0]
          if (!b) throw new Fail(409, 'VERSION_MISMATCH')
          await checkBotBudget(c, s.workspaceId, b.id, Fail, true)
          await c.query(
            'DELETE FROM github_grants WHERE workspace_id=$1 AND bot_id=$2 AND NOT(repo_id=ANY($3::uuid[]))',
            [s.workspaceId, b.id, repoIds],
          )
          await c.query('DELETE FROM github_challenges WHERE workspace_id=$1 AND bot_id=$2', [
            s.workspaceId,
            b.id,
          ])
          await c.query('DELETE FROM bot_repositories WHERE workspace_id=$1 AND bot_id=$2', [
            s.workspaceId,
            b.id,
          ])
          await c.query(
            'INSERT INTO bot_repositories(workspace_id,bot_id,repo_id) SELECT $1,$2,unnest($3::uuid[])',
            [s.workspaceId, b.id, repoIds],
          )
          await c.query(
            'INSERT INTO bot_revisions(workspace_id,bot_id,version,actor_id,config) VALUES($1,$2,$3,$4,$5)',
            [s.workspaceId, b.id, b.version, s.userId, JSON.stringify(input)],
          )
          await log(c, s, ref ? 'bot.update' : 'bot.create', b.id + '@' + b.version)
          return b
        })
      } catch (e) {
        if (e instanceof Error && 'code' in e && e.code === '23505') throw new Fail(409, 'BOT_EXISTS')
        throw e
      }
    },
  }
}
