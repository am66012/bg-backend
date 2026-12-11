import { Module } from '@nestjs/common';
import { BooksModule } from '../books/books.module';
import { SessionsModule } from '../sessions/sessions.module';
import { PlanController } from './plan.controller';
import { PlanService } from './plan.service';

@Module({
  imports: [BooksModule, SessionsModule],
  controllers: [PlanController],
  providers: [PlanService],
  exports: [PlanService],
})
export class PlanModule {}
