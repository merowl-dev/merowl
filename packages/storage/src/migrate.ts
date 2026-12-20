import { createStore } from './index'
async function run() {
  if (!process.env.DATABASE_URL && !process.env.PGHOST) throw new Error('未配置数据库')
  const store = createStore()
  try {
    await store.migrate()
    console.log('迁移完成')
  } finally {
    await store.close()
  }
}
run().catch(() => {
  console.error('迁移失败，请检查数据库连接、权限和迁移文件')
  process.exitCode = 1
})
