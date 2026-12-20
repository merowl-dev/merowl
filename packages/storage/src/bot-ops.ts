import type { PoolClient } from 'pg'
import { policyLock } from './policy'
type Actor = { workspaceId: string; userId: string }
type Member = Actor & { keys: string[] }
type Deps = {
  tx: <T>(fn: (c: PoolClient) => Promise<T>) => Promise<T>
  guard: (c: PoolClient, s: Actor) => Promise<void>
  log: (c: PoolClient, s: Actor, op: string, id: string) => Promise<void>
  Fail: new (status: number, code: string) => Error
}
type Target = { repoId: string; version: number; fullName: string; installation: string }
type Challenge = Target & Actor & { botId: string; appId: string }
type Decide = (config: unknown) => {
  reply: string | null
  suggestedLabel: string | null
  matched: boolean
  reasons: string[]
  comment: string
  label: string
  task: string
  platformWrites: false
}
type Delivery = { event: string; delivery: string }
export function botOps({ tx, guard, log, Fail }: Deps) {
  async function access<T>(s: Member, f: (c: PoolClient) => Promise<T>) {
    return tx(async (c) => {
      await guard(c, s)
      return f(c)
    })
  }
  async function check(c: PoolClient, s: Member, id: string, repoId: string, version: number) {
    const row = (
      await c.query<{ config: unknown }>(
        `SELECT b.config FROM bots b JOIN bot_repositories a ON a.workspace_id=b.workspace_id AND a.bot_id=b.id JOIN repositories r ON r.workspace_id=a.workspace_id AND r.id=a.repo_id
 WHERE b.workspace_id=$1 AND b.id=$2 AND r.id=$3 AND b.version=$4 AND r.mount_key=ANY($5::text[]) AND r.status='active' FOR SHARE`,
        [s.workspaceId, id, repoId, version, s.keys],
      )
    ).rows[0]
    if (!row) throw new Fail(409, 'BOT_CHANGED')
    return row.config
  }
  async function record(
    c: PoolClient,
    s: Member,
    id: string,
    d: Delivery & { repoId: string; version: number },
    config: unknown,
    decide: Decide,
    github = false,
  ) {
    const plan = decide(config)
    const row = (
      await c.query<{ id: string }>(
        `INSERT INTO bot_events(workspace_id,repo_id,bot_id,version,kind,delivery,event,plan,actor_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT DO NOTHING RETURNING id`,
        [
          s.workspaceId,
          d.repoId,
          id,
          d.version,
          github ? 'github' : 'simulation',
          d.delivery,
          d.event,
          JSON.stringify(plan),
          github ? null : s.userId,
        ],
      )
    ).rows[0]
    if (!row && !github) throw new Fail(409, 'DUPLICATE_EVENT')
    return { plan, duplicate: !row }
  }
  return {
    templates: (s: Member) =>
      access(
        s,
        async (c) =>
          (
            await c.query(
              'SELECT id,name,body FROM bot_templates WHERE workspace_id=$1 ORDER BY created_at DESC',
              [s.workspaceId],
            )
          ).rows,
      ),
    saveTemplate: (s: Member, name: string, body: object) =>
      access(s, async (c) => {
        const row = (
          await c.query<{ id: string }>(
            'INSERT INTO bot_templates(workspace_id,actor_id,name,body) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING id',
            [s.workspaceId, s.userId, name, JSON.stringify(body)],
          )
        ).rows[0]
        if (!row) throw new Fail(409, 'TEMPLATE_EXISTS')
        await log(c, s, 'bot.template.create', row.id)
        return row
      }),
    removeTemplate: (s: Member, id: string) =>
      access(s, async (c) => {
        if (
          !(await c.query('DELETE FROM bot_templates WHERE workspace_id=$1 AND id=$2', [s.workspaceId, id]))
            .rowCount
        )
          throw new Fail(404, 'NOT_FOUND')
        await log(c, s, 'bot.template.remove', id)
      }),
    simulate: (
      s: Member,
      id: string,
      d: Delivery & { repoId: string; version: number; revision?: number },
      decide: Decide,
    ) =>
      access(s, async (c) => {
        const config = await check(c, s, id, d.repoId, d.version)
        if (d.revision && d.revision !== d.version) {
          const previous = (
            await c.query<{ config: unknown }>(
              `SELECT config FROM bot_revisions WHERE workspace_id=$1 AND bot_id=$2 AND version=$3 AND (config->'repoIds') ? $4`,
              [s.workspaceId, id, d.revision, d.repoId],
            )
          ).rows[0]
          if (!previous) throw new Fail(409, 'BOT_CHANGED')
          return (await record(c, s, id, { ...d, version: d.revision }, previous.config, decide)).plan
        }
        return (await record(c, s, id, d, config, decide)).plan
      }),
    activity: (s: Member, id: string) =>
      access(s, async (c) => {
        const args = [s.workspaceId, id, s.keys]
        const events = (
          await c.query(
            `SELECT e.id,e.kind,e.repo_id AS "repoId",e.created_at AS "createdAt",e.version,e.event,e.plan
 FROM bot_events e JOIN repositories r ON r.id=e.repo_id AND r.workspace_id=e.workspace_id
 WHERE e.workspace_id=$1 AND e.bot_id=$2 AND r.status='active' AND r.mount_key=ANY($3::text[]) ORDER BY e.created_at DESC LIMIT 80`,
            args,
          )
        ).rows
        const calls = (
          await c.query(
            `SELECT q.id,q.repo_id AS "repoId",q.created_at AS "createdAt",(q.bot->>'version')::int AS version,q.phase,m.model,q.status,q.failure,q.cost,(q.input_tokens::bigint+q.output_tokens::bigint)::float8 AS tokens,round(extract(epoch FROM (a.finished_at-a.sent_at))*1000)::float8 AS duration
 FROM code_questions q LEFT JOIN ai_attempts a ON a.id=q.id AND a.workspace_id=q.workspace_id JOIN repositories r ON r.id=q.repo_id AND r.workspace_id=q.workspace_id JOIN ai_models m ON m.id=q.model_id AND m.workspace_id=q.workspace_id
 WHERE q.workspace_id=$1 AND q.bot->>'id'=$2 AND r.status='active' AND r.mount_key=ANY($3::text[]) ORDER BY q.created_at DESC LIMIT 80`,
            args,
          )
        ).rows
        return { events, calls }
      }),
    grants: (s: Member, id: string) =>
      access(
        s,
        async (c) =>
          (
            await c.query(
              `SELECT g.id,g.repo_id AS "repoId",g.full_name AS "fullName",g.installation,g.checked_at AS "checkedAt",g.permissions FROM github_grants g JOIN repositories r ON r.workspace_id=g.workspace_id AND r.id=g.repo_id WHERE g.workspace_id=$1 AND g.bot_id=$2 AND r.mount_key=ANY($3::text[]) AND r.status='active'`,
              [s.workspaceId, id, s.keys],
            )
          ).rows,
      ),
    startGrant: (s: Member, id: string, d: Target, appId: string, state: string, session: string) =>
      access(s, async (c) => {
        await check(c, s, id, d.repoId, d.version)
        await c.query(
          'DELETE FROM github_challenges WHERE expires<now() OR (workspace_id=$1 AND repo_id=$2 AND actor_id=$3)',
          [s.workspaceId, d.repoId, s.userId],
        )
        await c.query(
          'INSERT INTO github_challenges(digest,session_hash,workspace_id,actor_id,repo_id,bot_id,version,app_id,installation,full_name) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',
          [
            state,
            session,
            s.workspaceId,
            s.userId,
            d.repoId,
            id,
            d.version,
            appId,
            d.installation,
            d.fullName,
          ],
        )
        await log(c, s, 'github.start', id)
      }),
    consumeGrant: (state: string, session: string, user: string, appId: string) =>
      tx(async (c) => {
        const row = (
          await c.query<Challenge>(
            `DELETE FROM github_challenges WHERE digest=$1 AND session_hash=$2 AND actor_id=$3 AND app_id=$4 AND expires>now() RETURNING workspace_id AS "workspaceId",actor_id AS "userId",bot_id AS "botId",repo_id AS "repoId",app_id AS "appId",full_name AS "fullName",installation,version`,
            [state, session, user, appId],
          )
        ).rows[0]
        if (!row) throw new Fail(403, 'INVALID_STATE')
        await guard(c, row)
        return row
      }),
    finishGrant: (
      s: Challenge & Member,
      verified: { remoteId: string; accountId: string; permissions: object },
    ) =>
      access(s, async (c) => {
        await policyLock(c, s.workspaceId)
        await check(c, s, s.botId, s.repoId, s.version)
        const change = await c.query(
          'INSERT INTO github_grants(workspace_id,repo_id,bot_id,app_id,installation,remote_id,full_name,account_id,actor_id,permissions) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT DO NOTHING',
          [
            s.workspaceId,
            s.repoId,
            s.botId,
            s.appId,
            s.installation,
            verified.remoteId,
            s.fullName,
            verified.accountId,
            s.userId,
            JSON.stringify(verified.permissions),
          ],
        )
        if (!change.rowCount) throw new Fail(409, 'GRANT_EXISTS')
        await log(c, s, 'github.verify', s.botId)
      }),
    detachGrant: (s: Member, id: string, grant: string) =>
      access(s, async (c) => {
        await policyLock(c, s.workspaceId)
        if (
          !(
            await c.query('DELETE FROM github_grants WHERE workspace_id=$1 AND bot_id=$2 AND id=$3', [
              s.workspaceId,
              id,
              grant,
            ])
          ).rowCount
        )
          throw new Fail(404, 'NOT_FOUND')
        await log(c, s, 'github.detach', id)
      }),
    revokeInstallation: (appId: string, installation: string, ids?: string[]) =>
      tx(async (c) => {
        await c.query(
          'DELETE FROM github_grants WHERE app_id=$1 AND installation=$2 AND ($3::text[] IS NULL OR remote_id=ANY($3::text[]))',
          [appId, installation, ids ?? null],
        )
        await c.query('DELETE FROM github_challenges WHERE app_id=$1 AND installation=$2', [
          appId,
          installation,
        ])
      }),
    delivery: (
      d: Delivery & {
        sample: object
        installation: string
        appId: string
        remoteId: string
        fullName: string
      },
      keys: (space: string) => string[],
    ) =>
      tx(async (c) => {
        const row = (
          await c.query<{
            grantId: string
            workspaceId: string
            repoId: string
            botId: string
            userId: string
            version: number
            config: unknown
          }>(
            `SELECT g.id AS "grantId",g.workspace_id AS "workspaceId",g.repo_id AS "repoId",g.bot_id AS "botId",g.actor_id AS "userId",b.version,b.config
 FROM github_grants g JOIN bots b ON (g.workspace_id,g.bot_id)=(b.workspace_id,b.id)
 WHERE g.app_id=$1 AND g.installation=$2 AND g.remote_id=$3 AND lower(g.full_name)=lower($4) FOR SHARE`,
            [d.appId, d.installation, d.remoteId, d.fullName],
          )
        ).rows[0]
        if (!row) return
        const s = { ...row, keys: keys(row.workspaceId) }
        await guard(c, s)
        await check(c, s, row.botId, row.repoId, row.version)
        await c.query(
          "INSERT INTO github_work(workspace_id,repo_id,actor_id,grant_id,bot_id,version,kind,delivery,event,sample) VALUES($1,$2,$3,$4,$5,$6,'event',$7,$8,$9) ON CONFLICT DO NOTHING",
          [
            row.workspaceId,
            row.repoId,
            row.userId,
            row.grantId,
            row.botId,
            row.version,
            d.delivery,
            d.event,
            JSON.stringify(d.sample),
          ],
        )
      }),
  }
}
