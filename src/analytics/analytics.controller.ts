import { Controller, Get, Header, Res } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Response } from 'express';
import { Model } from 'mongoose';
import { CurrentUser } from '../auth/current-user.decorator';
import { Book } from '../books/book.schema';
import { BooksService } from '../books/books.service';
import { daysBetween } from '../common/dates';
import { oid } from '../common/mongo';
import { Note } from '../notes/note.schema';
import { NotesService } from '../notes/notes.service';
import { PlanService, RESTART_AFTER_DAYS } from '../plan/plan.service';
import { ReadingSession } from '../sessions/session.schema';
import { SessionsService } from '../sessions/sessions.service';
import type { PublicUser } from '../users/user.schema';
import { AnalyticsService } from './analytics.service';

@Controller()
export class AnalyticsController {
  constructor(
    private readonly analytics: AnalyticsService,
    private readonly books: BooksService,
    private readonly sessions: SessionsService,
    private readonly notes: NotesService,
    private readonly plans: PlanService,
    @InjectModel(Book.name) private readonly bookModel: Model<Book>,
    @InjectModel(ReadingSession.name) private readonly sessionModel: Model<ReadingSession>,
    @InjectModel(Note.name) private readonly noteModel: Model<Note>,
  ) {}

  /**
   * GET /api/home → everything the Home screen needs, in priority order: the primary book and
   * where to pick up, today's reading, the last session and notes, and the week.
   */
  @Get('home')
  async home(@CurrentUser() user: PublicUser) {
    const today = this.analytics.today(user);
    const [primary, reading, last, week] = await Promise.all([
      this.books.findPrimary(user.id),
      this.books.list(user.id, 'reading'),
      this.sessions.latest(user.id),
      this.analytics.week(user),
    ]);

    const gap = last ? daysBetween(last.day, today) : null;
    const [plan, lastBookSession, recentNotes] = primary
      ? await Promise.all([
          this.plans.forBook(user, primary),
          this.sessions.latest(user.id, primary.id),
          this.notes.list(user.id, { bookId: primary.id, limit: 3 }),
        ])
      : [null, null, []];

    return {
      today,
      primary: primary ? this.books.toClient(primary) : null,
      plan,
      lastSession: lastBookSession,
      recentNotes,
      daysSinceLastSession: gap,
      restart: gap !== null && gap >= RESTART_AFTER_DAYS,
      otherReading: reading.filter((b) => !primary || b.id !== primary.id).map((b) => this.books.toClient(b)),
      week,
    };
  }

  /** GET /api/analytics → totals, streaks, weekly and daily reading time, per-book time */
  @Get('analytics')
  summary(@CurrentUser() user: PublicUser) {
    return this.analytics.summary(user);
  }

  /** GET /api/export → a JSON backup of everything (downloaded as a file) */
  @Get('export')
  @Header('Cache-Control', 'no-store')
  async export(@CurrentUser() user: PublicUser, @Res({ passthrough: true }) res: Response) {
    const uid = oid(user.id);
    const [books, sessions, notes] = await Promise.all([
      this.bookModel.find({ userId: uid }).sort({ createdAt: 1 }).exec(),
      this.sessionModel.find({ userId: uid }).sort({ startedAt: 1 }).exec(),
      this.noteModel.find({ userId: uid }).sort({ createdAt: 1 }).exec(),
    ]);
    const stamp = this.analytics.today(user);
    res.setHeader('Content-Disposition', `attachment; filename="bindgram-export-${stamp}.json"`);
    return {
      format: 'bindgram-export',
      version: 1,
      exportedAt: new Date().toISOString(),
      user: { name: user.name, email: user.email, settings: user.settings },
      books: books.map((b) => this.books.toClient(b)),
      sessions,
      notes,
    };
  }
}
