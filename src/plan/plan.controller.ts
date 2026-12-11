import { Controller, Get, Param } from '@nestjs/common';
import { CurrentUser } from '../auth/current-user.decorator';
import { BooksService } from '../books/books.service';
import { ParseObjectIdPipe } from '../common/mongo';
import type { PublicUser } from '../users/user.schema';
import { PlanService } from './plan.service';

@Controller('books')
export class PlanController {
  constructor(
    private readonly books: BooksService,
    private readonly plans: PlanService,
  ) {}

  /** GET /api/books/:id/plan → { plan } (today's reading, upcoming sessions, finish estimate, assumptions) */
  @Get(':id/plan')
  async plan(@CurrentUser() user: PublicUser, @Param('id', ParseObjectIdPipe) id: string) {
    const book = await this.books.get(user.id, id);
    return { plan: await this.plans.forBook(user, book) };
  }
}
