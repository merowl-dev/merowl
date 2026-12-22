import { startIssueAutomation } from './issue-auto'
import { startPublication } from './issue-publication'
import { startGithub } from './github-jobs'
import { startQuestions } from './questions'
import { startPrReviews } from './pr-reviews'
import { startIndexer } from './indexer'
import { Queue, Worker } from 'bullmq'
import { drizzle } from 'drizzle-orm/node-postgres'
import { Pool } from 'pg'
import { randomUUID } from 'node:crypto'
import { processProbe, receipts } from './probe'

const connection = {
  host: process.env.REDIS_HOST ?? '127.0.0.1',
  port: Number(process.env.REDIS_PORT ?? 6379),
  password: process.env.REDIS_PASSWORD || undefined,
}
const name = 'merowl-probe'

async function start() {
  if (process.argv.includes('--enqueue')) {
    const queue = new Queue(name, { connection })
    try {
      const id = randomUUID()
      await queue.add('probe', { id }, { jobId: id, attempts: 3, removeOnComplete: 100 })
      console.log(id)
    } finally {
      await queue.close()
    }
    return
  }
  if (!process.env.DATABASE_URL && !process.env.PGHOST) throw new Error('请配置 DATABASE_URL 或 PGHOST')
  const pool = new Pool({ connectionString: process.env.DATABASE_URL })
  const db = drizzle(pool)
  await pool.query('SELECT 1 FROM probe_receipts LIMIT 0')
  const stopAutomation = startIssueAutomation(pool)
  const stopPublication = startPublication(pool)
  const closeGithub = startGithub(pool)
  const closeQuestions = startQuestions(pool, connection)
  const closePrReviews = startPrReviews(pool, connection)
  const closeIndexer = startIndexer(pool, connection)
  const worker = new Worker(
    name,
    (job) =>
      processProbe(job.data, async (id) => {
        await db.insert(receipts).values({ id }).onConflictDoNothing()
      }),
    { connection },
  )
  worker.on('error', () => console.error('队列连接异常'))
  worker.on('failed', (job) => console.error('探针任务失败', job?.id))
  const stop = async () => {
    await stopAutomation()
    await stopPublication()
    await closeGithub()
    await closeQuestions()
    await closePrReviews()
    await closeIndexer()
    await worker.close()
    await pool.end()
  }
  process.once('SIGTERM', stop)
  process.once('SIGINT', stop)
}

void start().catch(() => {
  console.error('Worker 启动或投递失败，请检查数据库、迁移和队列连接')
  process.exit(1)
})
