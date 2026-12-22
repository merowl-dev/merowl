import { issueStore } from './issues'
export { issueStore, fingerprint } from './issues'
import { githubStore } from './github'
export { githubStore } from './github'
import { intelligenceStore } from './intelligence'
import { pullReviewStore } from './pull-reviews'
export { pullReviewStore } from './pull-reviews'
import { repositoryStore, RepositoryError } from './repositories'
export { repositoryStore, RepositoryError } from './repositories'
import { and, desc, eq, isNull, sql } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/node-postgres'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import { Pool } from 'pg'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { users, members, sessions, workspaces, auditEvents, initialization } from './schema'

const active = and(
  isNull(sessions.revokedAt),
  sql`${sessions.expiresAt}>now()`,
  sql`${sessions.lastSeenAt}>now()-interval '30 minutes'`,
)
export function createStore(
  pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    connectionTimeoutMillis: 3000,
    statement_timeout: 10000,
  }),
) {
  pool.on('error', () => console.error('数据库连接异常'))
  const db = drizzle(pool)
  type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0]
  async function audit(tx: Tx, userId: string, operation: string) {
    const spaces = await tx
      .select({ workspaceId: members.workspaceId })
      .from(members)
      .where(and(eq(members.userId, userId), isNull(members.revokedAt)))
    if (spaces.length)
      await tx
        .insert(auditEvents)
        .values(
          spaces.map((s) => ({ ...s, actorId: userId, operation, targetRef: 'self', outcome: 'success' })),
        )
  }
  async function workspaceList(userId: string, limit: number, byId?: string, before?: string) {
    return db
      .select({ id: workspaces.id, name: workspaces.name, role: members.role })
      .from(members)
      .innerJoin(workspaces, eq(workspaces.id, members.workspaceId))
      .where(
        and(
          eq(members.userId, userId),
          isNull(members.revokedAt),
          byId ? eq(workspaces.id, byId) : undefined,
          before
            ? sql`(${workspaces.createdAt},${workspaces.id}) < (SELECT created_at,id FROM workspaces WHERE id=${before}::uuid)`
            : undefined,
        ),
      )
      .orderBy(desc(workspaces.createdAt), desc(workspaces.id))
      .limit(limit)
  }
  return {
    cases: issueStore(pool, RepositoryError),
    github: githubStore(pool, RepositoryError),
    repositories: repositoryStore(pool),
    intelligence: intelligenceStore(pool, RepositoryError),
    pulls: pullReviewStore(pool, RepositoryError),
    close: () => pool.end(),
    async migrate() {
      const client = await pool.connect()
      try {
        await client.query('select pg_advisory_lock(84773501)')
        await migrate(drizzle(client), { migrationsFolder: join(__dirname, '../migrations') })
      } finally {
        client.release(true)
      }
    },
    async initialized() {
      return (await db.select().from(initialization).limit(1)).length === 1
    },
    async setup(data: { login: string; email?: string; passwordHash: string; workspaceName: string }) {
      return db.transaction(async (tx) => {
        await tx.execute(sql`select pg_advisory_xact_lock(84773502)`)
        if ((await tx.select().from(initialization)).length) return null
        const userId = randomUUID(),
          workspaceId = randomUUID()
        await tx
          .insert(users)
          .values({ id: userId, login: data.login, email: data.email, passwordHash: data.passwordHash })
        await tx.insert(initialization).values({ adminId: userId })
        await tx.insert(workspaces).values({ id: workspaceId, name: data.workspaceName })
        await tx.insert(members).values({ workspaceId, userId, role: 'owner' })
        await audit(tx, userId, 'setup')
        return workspaceId
      })
    },
    async findUser(kind: 'login' | 'email' | 'id', identifier: string) {
      const column = kind === 'login' ? users.login : users.email
      return (
        await db
          .select()
          .from(users)
          .where(kind === 'id' ? eq(users.id, identifier) : sql`lower(${column})=lower(${identifier}::text)`)
          .limit(1)
      )[0]
    },
    async open(userId: string, version: number, tokenDigest: string, old?: string) {
      return db.transaction(async (tx) => {
        const [user] = await tx.select().from(users).where(eq(users.id, userId)).for('update')
        if (!user || user.disabledAt || user.passwordVersion !== version) return false
        if (old)
          await tx
            .update(sessions)
            .set({ revokedAt: sql`now()` })
            .where(eq(sessions.tokenDigest, old))
        await tx.insert(sessions).values({ userId, tokenDigest, expiresAt: sql`now()+interval '12 hours'` })
        await audit(tx, userId, 'login')
        return true
      })
    },
    async session(token: string, touch = false) {
      const [row] = await db
        .select({
          userId: users.id,
          login: users.login,
          adminId: initialization.adminId,
          expiresAt: sessions.expiresAt,
        })
        .from(sessions)
        .innerJoin(users, eq(users.id, sessions.userId))
        .leftJoin(initialization, eq(initialization.adminId, users.id))
        .where(and(eq(sessions.tokenDigest, token), active, isNull(users.disabledAt)))
      if (!row) return null
      if (touch)
        await db
          .update(sessions)
          .set({ lastSeenAt: sql`now()` })
          .where(
            and(
              eq(sessions.tokenDigest, token),
              active,
              sql`${sessions.lastSeenAt}<now()-interval '1 minute'`,
            ),
          )
      return {
        userId: row.userId,
        login: row.login,
        systemAdmin: row.adminId !== null,
        expiresAt: row.expiresAt.toISOString(),
      }
    },
    async logout(token: string) {
      await db.transaction(async (tx) => {
        const [row] = await tx
          .update(sessions)
          .set({ revokedAt: sql`now()` })
          .where(and(eq(sessions.tokenDigest, token), isNull(sessions.revokedAt)))
          .returning({ userId: sessions.userId })
        if (row) await audit(tx, row.userId, 'logout')
      })
    },
    async revokeAll(userId: string, version: number, token: string, newHash?: string) {
      return db.transaction(async (tx) => {
        const [user] = await tx.select().from(users).where(eq(users.id, userId)).for('update')
        if (!user || user.disabledAt || user.passwordVersion !== version) return false
        if (
          !(
            await tx
              .select()
              .from(sessions)
              .where(and(eq(sessions.tokenDigest, token), eq(sessions.userId, userId), active))
              .for('update')
          ).length
        )
          return false
        await tx
          .update(users)
          .set({ passwordVersion: version + 1, passwordHash: newHash ?? user.passwordHash })
          .where(eq(users.id, userId))
        await tx
          .update(sessions)
          .set({ revokedAt: sql`now()` })
          .where(and(eq(sessions.userId, userId), isNull(sessions.revokedAt)))
        await audit(tx, userId, newHash ? 'password.change' : 'logout.all')
        return true
      })
    },
    workspaceList,
  }
}
export type Store = ReturnType<typeof createStore>

export type { IndexData } from './code-store'

export { intelligenceStore } from './intelligence'
export { question as batchQuestion } from './intake'
