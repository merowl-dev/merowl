import 'reflect-metadata'
import { authRoutes } from './auth'
import { Controller, Get, Module } from '@nestjs/common'
import { NestFactory } from '@nestjs/core'
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify'

@Controller('api/health')
class HealthController {
  @Get('live')
  live() {
    return { service: 'merowl-api', status: 'ok' }
  }
}

@Module({ controllers: [HealthController] })
class AppModule {}

export async function createApp() {
  const app = await NestFactory.create<NestFastifyApplication>(
    AppModule,
    new FastifyAdapter({ bodyLimit: 262144 }),
    { logger: ['warn', 'error'] },
  )
  app.getHttpAdapter().getInstance().register(authRoutes, { prefix: '/api/v1' })
  return app
}
