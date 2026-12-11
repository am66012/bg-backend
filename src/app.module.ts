import { resolve } from 'path';
import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { MongooseModule } from '@nestjs/mongoose';
import { ThrottlerModule } from '@nestjs/throttler';
import { AiModule } from './ai/ai.module';
import { AnalyticsModule } from './analytics/analytics.module';
import { AuthModule } from './auth/auth.module';
import { BooksModule } from './books/books.module';
import { ProxyAwareThrottlerGuard } from './common/proxy-aware-throttler.guard';
import { ModelsModule } from './common/models.module';
import { HealthController } from './health/health.controller';
import { NotesModule } from './notes/notes.module';
import { PlanModule } from './plan/plan.module';
import { SessionsModule } from './sessions/sessions.module';
import { StorageModule } from './storage/storage.module';
import { UsersModule } from './users/users.module';

if (!process.env.MONGODB_URI || !process.env.JWT_SECRET) {
  throw new Error('MONGODB_URI and JWT_SECRET must be set in .env');
}

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: resolve(__dirname, '..', '.env'),
    }),
    ThrottlerModule.forRoot([{ ttl: 60_000, limit: 180 }]),
    MongooseModule.forRoot(process.env.MONGODB_URI),
    ModelsModule,
    StorageModule,
    AiModule,
    UsersModule,
    AuthModule,
    BooksModule,
    SessionsModule,
    NotesModule,
    PlanModule,
    AnalyticsModule,
  ],
  controllers: [HealthController],
  // Throttle first, then require a session everywhere except routes marked @Public().
  providers: [{ provide: APP_GUARD, useClass: ProxyAwareThrottlerGuard }],
})
export class AppModule {}
