import { createApp } from './app'

async function start() {
  const app = await createApp()
  app.enableShutdownHooks()
  await app.listen(Number(process.env.PORT ?? 3000), process.env.HOST ?? '127.0.0.1')
}

void start().catch(() => {
  console.error('API 启动失败，请检查服务地址、端口和环境变量')
  process.exit(1)
})
