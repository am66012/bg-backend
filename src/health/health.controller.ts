import { Controller, Get } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import type { Connection } from 'mongoose';
import { AiService } from '../ai/ai.service';
import { Public } from '../auth/public.decorator';
import { StorageService } from '../storage/storage.service';

@Controller('health')
export class HealthController {
  constructor(
    @InjectConnection() private readonly db: Connection,
    private readonly storage: StorageService,
    private readonly ai: AiService,
  ) {}

  /** Render's health check, and feature flags for the UI. */
  @Public()
  @Get()
  check() {
    const db = ['disconnected', 'connected', 'connecting', 'disconnecting'][this.db.readyState] ?? 'unknown';
    return {
      status: 'ok',
      service: 'bg-backend',
      db,
      features: { uploads: this.storage.enabled, ai: this.ai.enabled },
      time: new Date().toISOString(),
    };
  }
}
