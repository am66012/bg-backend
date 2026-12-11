import { BadRequestException, Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query, ServiceUnavailableException } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { CurrentUser } from '../auth/current-user.decorator';
import { ParseObjectIdPipe } from '../common/mongo';
import type { PublicUser } from '../users/user.schema';
import { CreateNoteDto, ListNotesQuery, ReviewOrganizedDto, UpdateNoteDto } from './notes.dto';
import { NotesAiService } from './notes-ai.service';
import { GENERATION_TIMEOUT_MS, NotesWriterService } from './notes-writer.service';
import { NoteDocument } from './note.schema';
import { NotesService } from './notes.service';

@Controller('notes')
export class NotesController {
  constructor(
    private readonly notes: NotesService,
    private readonly notesAi: NotesAiService,
    private readonly writer: NotesWriterService,
  ) {}

  /** A generation that never finished (e.g. the server restarted mid-way) is reported as failed so it can be retried. */
  private async settleStale(notes: NoteDocument[]) {
    const cutoff = Date.now() - GENERATION_TIMEOUT_MS;
    for (const n of notes) {
      if (n.generationStatus === 'pending' && (n.generationStartedAt?.getTime() ?? 0) < cutoff) {
        n.generationStatus = 'failed';
        n.generationError = "The note wasn't finished. Try again.";
        await n.save();
      }
    }
    return notes;
  }

  /** GET /api/notes?q=&bookId=&type=&tag=&pinned= → { notes } */
  @Get()
  async list(@CurrentUser() user: PublicUser, @Query() q: ListNotesQuery) {
    return { notes: await this.settleStale(await this.notes.list(user.id, q)) };
  }

  /** GET /api/notes/tags → { tags: [{ tag, count }] } */
  @Get('tags')
  async tags(@CurrentUser() user: PublicUser) {
    return { tags: await this.notes.tags(user.id) };
  }

  /** POST /api/notes → { note } */
  @Post()
  async create(@CurrentUser() user: PublicUser, @Body() dto: CreateNoteDto) {
    const note = await this.notes.create(user.id, dto);
    if (dto.generate && this.writer.enabled) return { note: await this.writer.start(note) };
    return { note };
  }

  /** POST /api/notes/:id/generate → { note } (pending): (re)write the AI study note in the background */
  @Post(':id/generate')
  @HttpCode(200)
  @Throttle({ default: { ttl: 60_000, limit: 20 } })
  async generate(@CurrentUser() user: PublicUser, @Param('id', ParseObjectIdPipe) id: string) {
    if (!this.writer.enabled) throw new ServiceUnavailableException('AI is not configured');
    const note = await this.notes.get(user.id, id);
    if (note.generationStatus === 'pending' && (note.generationStartedAt?.getTime() ?? 0) > Date.now() - GENERATION_TIMEOUT_MS) {
      throw new BadRequestException('This note is already being written.');
    }
    return { note: await this.writer.start(note) };
  }

  /** PATCH /api/notes/:id → { note } */
  @Patch(':id')
  async update(@CurrentUser() user: PublicUser, @Param('id', ParseObjectIdPipe) id: string, @Body() dto: UpdateNoteDto) {
    return { note: await this.notes.update(user.id, id, dto) };
  }

  /** POST /api/notes/:id/organize → { note } with an AI suggestion (organizedStatus "suggested") */
  @Post(':id/organize')
  @HttpCode(200)
  @Throttle({ default: { ttl: 60_000, limit: 15 } })
  async organize(@CurrentUser() user: PublicUser, @Param('id', ParseObjectIdPipe) id: string) {
    return { note: await this.notesAi.organize(user.id, id) };
  }

  /** POST /api/notes/:id/organized { action: accept|reject, organized?, organizedTitle? } → { note } */
  @Post(':id/organized')
  @HttpCode(200)
  async review(@CurrentUser() user: PublicUser, @Param('id', ParseObjectIdPipe) id: string, @Body() dto: ReviewOrganizedDto) {
    return { note: await this.notesAi.review(user.id, id, dto) };
  }

  /** DELETE /api/notes/:id → 204 */
  @Delete(':id')
  @HttpCode(204)
  remove(@CurrentUser() user: PublicUser, @Param('id', ParseObjectIdPipe) id: string) {
    return this.notes.remove(user.id, id);
  }
}
