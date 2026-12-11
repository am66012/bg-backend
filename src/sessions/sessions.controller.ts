import { Body, Controller, Delete, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { CurrentUser } from '../auth/current-user.decorator';
import { ParseObjectIdPipe } from '../common/mongo';
import type { PublicUser } from '../users/user.schema';
import { CreateSessionDto, ListSessionsQuery } from './sessions.dto';
import { SessionsService } from './sessions.service';

@Controller('sessions')
export class SessionsController {
  constructor(private readonly sessions: SessionsService) {}

  /** GET /api/sessions?bookId=&limit=&before= → { sessions } (newest first) */
  @Get()
  async list(@CurrentUser() user: PublicUser, @Query() q: ListSessionsQuery) {
    return { sessions: await this.sessions.list(user.id, q) };
  }

  /** POST /api/sessions → { session, book, finished } */
  @Post()
  create(@CurrentUser() user: PublicUser, @Body() dto: CreateSessionDto) {
    return this.sessions.create(user, dto);
  }

  /** DELETE /api/sessions/:id → 204 */
  @Delete(':id')
  @HttpCode(204)
  remove(@CurrentUser() user: PublicUser, @Param('id', ParseObjectIdPipe) id: string) {
    return this.sessions.remove(user.id, id);
  }
}
