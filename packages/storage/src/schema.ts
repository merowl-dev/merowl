import {
  pgTable,
  uuid,
  timestamp,
  text,
  boolean,
  integer,
  primaryKey,
  foreignKey,
  uniqueIndex,
  index,
  check,
} from 'drizzle-orm/pg-core'
import { sql } from 'drizzle-orm'
const id = () => uuid('id').defaultRandom().primaryKey()
const time = (key: string) => timestamp(key, { withTimezone: true })
const created = () => time('created_at').defaultNow().notNull()
export const users = pgTable(
  'users',
  {
    id: id(),
    login: text('login').notNull(),
    email: text('email'),
    passwordHash: text('password_hash').notNull(),
    passwordVersion: integer('password_version').notNull().default(1),
    disabledAt: time('disabled_at'),
    createdAt: created(),
  },
  (t) => [
    uniqueIndex('users_login').on(sql`lower(${t.login})`),
    uniqueIndex('users_email')
      .on(sql`lower(${t.email})`)
      .where(sql`${t.email} is not null`),
    check('users_login_check', sql`btrim(${t.login}) <> ''`),
  ],
)
export const initialization = pgTable(
  'initialization',
  {
    singleton: boolean('singleton').primaryKey().default(true),
    adminId: uuid('admin_id')
      .notNull()
      .references(() => users.id),
    initializedAt: time('initialized_at').defaultNow().notNull(),
  },
  (t) => [check('initialization_singleton_check', sql`${t.singleton}`)],
)
export const sessions = pgTable(
  'sessions',
  {
    tokenDigest: text('token_digest').primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    createdAt: created(),
    lastSeenAt: time('last_seen_at').defaultNow().notNull(),
    expiresAt: time('expires_at').notNull(),
    revokedAt: time('revoked_at'),
  },
  (t) => [
    index('sessions_by_user')
      .on(t.userId)
      .where(sql`${t.revokedAt} is null`),
  ],
)
export const workspaces = pgTable('workspaces', {
  id: id(),
  name: text('name').notNull(),
  createdAt: created(),
})
export const members = pgTable(
  'members',
  {
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    role: text('role', { enum: ['owner', 'admin', 'maintainer', 'developer', 'viewer'] }).notNull(),
    revokedAt: time('revoked_at'),
  },
  (t) => [
    primaryKey({ columns: [t.workspaceId, t.userId] }),
    uniqueIndex('one_owner')
      .on(t.workspaceId)
      .where(sql`${t.role}='owner' AND ${t.revokedAt} is null`),
    index('member_spaces')
      .on(t.userId, t.workspaceId)
      .where(sql`${t.revokedAt} is null`),
    check('members_role_check', sql`${t.role} IN ('owner','admin','maintainer','developer','viewer')`),
  ],
)
export const projects = pgTable(
  'projects',
  {
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    id: uuid('id').defaultRandom().notNull(),
    name: text('name').notNull(),
  },
  (t) => [primaryKey({ columns: [t.workspaceId, t.id] })],
)
export const auditEvents = pgTable(
  'audit_events',
  {
    id: id(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    actorId: uuid('actor_id'),
    operation: text('operation').notNull(),
    targetRef: text('target_ref').notNull(),
    outcome: text('outcome').notNull(),
    createdAt: created(),
  },
  (t) => [
    foreignKey({
      columns: [t.workspaceId, t.actorId],
      foreignColumns: [members.workspaceId, members.userId],
    }),
    index('audit_history').on(t.workspaceId, t.createdAt.desc(), t.id),
  ],
)
