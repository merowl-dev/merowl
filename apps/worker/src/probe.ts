import { pgTable, text, timestamp } from 'drizzle-orm/pg-core'
import { z } from 'zod'

export const receipts = pgTable('probe_receipts', {
  id: text('id').primaryKey(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
})

const input = z.strictObject({ id: z.string().uuid() })

export async function processProbe(data: unknown, save: (id: string) => Promise<void>) {
  const { id } = input.parse(data)
  await save(id)
  return { id }
}
