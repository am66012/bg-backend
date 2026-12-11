import { Module } from '@nestjs/common';
import { BooksModule } from '../books/books.module';
import { NotesModule } from '../notes/notes.module';
import { PlanModule } from '../plan/plan.module';
import { SessionsModule } from '../sessions/sessions.module';
import { AnalyticsController } from './analytics.controller';
import { AnalyticsService } from './analytics.service';

@Module({
  imports: [BooksModule, SessionsModule, NotesModule, PlanModule],
  controllers: [AnalyticsController],
  providers: [AnalyticsService],
})
export class AnalyticsModule {}
