import { z } from 'zod'
const id = z.string().uuid()
const version = z.number().int().min(1).max(2147483646)
const text = (size: number) =>
  z
    .string()
    .trim()
    .max(size)
    .refine((v) => !/[\x00-\x08\x0b-\x1f]/.test(v))
export const botRef = z.strictObject({ id, version })
export const eventKinds = z.enum([
  'issues.opened',
  'issues.reopened',
  'issues.labeled',
  'issue_comment.created',
  'pull_request.opened',
  'pull_request.synchronize',
  'pull_request.ready_for_review',
])
const terms = z.array(text(80).refine((s) => s.length > 0)).max(20)
export const eventRules = z.strictObject({
  events: z.array(eventKinds).max(7),
  includeLabels: terms,
  excludeLabels: terms,
  keywords: terms,
  branches: terms,
  ignoreDrafts: z.boolean(),
  autoIssue: z.boolean().optional(),
})
export type EventRules = z.infer<typeof eventRules>
export const emptyRules = (): EventRules => ({
  events: [],
  includeLabels: [],
  excludeLabels: [],
  keywords: [],
  branches: [],
  ignoreDrafts: true,
})
export const botConfig = z.strictObject({
  rules: eventRules.default(emptyRules),
  name: text(48).refine((s) => s.length > 0),
  avatar: z.enum(['owl', 'code', 'shield', 'book', 'zap']),
  role: z.enum(['maintainer', 'issue', 'review', 'knowledge', 'custom']),
  duties: text(240).refine((s) => s.length > 0),
  prompt: text(600),
  tone: z.enum(['专业', '简洁', '友好', '教学']),
  mode: z.enum(['observe', 'assist', 'auto']).default('observe'),
  enabled: z.boolean(),
  modelId: id,
  budget: z.number().finite().min(0).max(1000000).multipleOf(0.0001),
  repoIds: z
    .array(id)
    .max(100)
    .refine((ids) => new Set(ids).size === ids.length),
  permissions: z.strictObject({
    ask: z.boolean(),
    analysis: z.boolean(),
    knowledge: z.boolean(),
    remote: z.boolean(),
    comment: z.boolean(),
    label: z.boolean(),
  }),
})
export const botUpdate = botConfig.extend({ version })
export type BotConfig = z.infer<typeof botConfig>
export type Bot = BotConfig & {
  id: string
  version: number
  used: string
  held: string
  calls: number
  updatedAt: string
}
export type BotStamp = Pick<Bot, 'id' | 'version' | 'name' | 'role' | 'duties' | 'tone' | 'prompt' | 'mode'>
export type PromptRevision = Pick<Bot, 'version' | 'prompt' | 'tone' | 'duties' | 'role' | 'updatedAt'>
// 平台扩展端口。当前事件消费者仅生成只读计划。
export interface BotExtensions {
  match(event: {
    provider: 'github' | 'gitee' | 'gitlab'
    delivery: string
    repoId: string
    kind: 'issue' | 'pull_request'
  }): Promise<boolean>
  record(run: { bot: BotStamp; taskId: string; state: string }): Promise<void>
  template(config: BotConfig): Omit<BotConfig, 'repoIds' | 'modelId' | 'enabled'>
  simulate(input: { bot: BotStamp; repoId: string; snapshotId: string }): Promise<readonly string[]>
  platformPermissions(installation: string, repoId: string): Promise<readonly ('comment' | 'label')[]>
}

export const sampleInput = z.strictObject({
  revision: version.optional(),
  repoId: id,
  version,
  delivery: id,
  event: eventKinds,
  title: text(256),
  labels: terms,
  branch: text(160),
  draft: z.boolean(),
  fromBot: z.boolean(),
})
export const templateInput = z.strictObject({
  format: z.literal('merowl.bot/1'),
  config: botConfig
    .pick({ avatar: true, role: true, duties: true, prompt: true, tone: true, rules: true })
    .extend({ ask: z.boolean(), analysis: z.boolean(), knowledge: z.boolean() })
    .refine(
      (v) =>
        !/(?:-----BEGIN [A-Z ]*PRIVATE KEY-----|github_pat_|gh[pousr]_|sk-[A-Za-z0-9_-]{16,}|bearer +[a-z0-9_-]{8,})/i.test(
          JSON.stringify(v),
        ),
    ),
})
export type Portable = z.infer<typeof templateInput>
export const namedTemplate = z.strictObject({
  name: text(48).refine((s) => s.length > 0),
  body: templateInput,
})
export const githubTarget = z.strictObject({
  repoId: id,
  version,
  installation: z.string().regex(/^[1-9][0-9]{0,15}$/),
  fullName: z
    .string()
    .max(160)
    .regex(/^[A-Za-z0-9-]+\/[A-Za-z0-9_.-]+$/)
    .refine((s) => !['.', '..'].includes(s.split('/')[1] ?? '')),
})
export type GitHubTarget = z.infer<typeof githubTarget>
export type PlanPreview = {
  reply: string | null
  suggestedLabel: string | null
  matched: boolean
  reasons: string[]
  comment: string
  label: string
  task: string
  platformWrites: false
}
export type BotEvent = {
  id: string
  kind: 'simulation' | 'github'
  event: string
  repoId: string
  version: number
  plan: PlanPreview
  createdAt: string
}
export type BotCall = {
  id: string
  version: number
  repoId: string
  status: string
  phase: string | null
  model: string
  createdAt: string
  failure: string | null
  cost: string | null
  duration: number | null
  tokens: number | null
}
export type BotActivity = { events: BotEvent[]; calls: BotCall[] }
export type GitHubStatus = {
  configured: boolean
  webhook: boolean
  callback: string
  installUrl: string | null
  grants: {
    id: string
    repoId: string
    fullName: string
    installation: string
    checkedAt: string
    permissions: Record<string, string>
  }[]
}
