import { Injectable } from '@nestjs/common';
import { BookDocument } from '../books/book.schema';
import { daysBetween, localDate } from '../common/dates';
import { SessionsService } from '../sessions/sessions.service';
import type { PublicUser } from '../users/user.schema';
import { buildPlan, Plan } from './plan.calc';

/** Days without a session after which today's reading becomes a small restart. */
export const RESTART_AFTER_DAYS = 3;

@Injectable()
export class PlanService {
  constructor(private readonly sessions: SessionsService) {}

  async forBook(user: PublicUser, book: BookDocument): Promise<Plan> {
    const bookId = String(book._id);
    const tz = user.settings.timezone;
    const today = localDate(new Date(), tz);
    const [pace, todays, last] = await Promise.all([
      this.sessions.pace(user.id, bookId),
      this.sessions.since(user.id, today),
      this.sessions.latest(user.id),
    ]);
    const mine = todays.filter((s) => String(s.bookId) === bookId);
    const gap = last ? daysBetween(last.day, today) : 0;

    return buildPlan({
      totalPages: book.totalPages,
      currentPage: book.currentPage,
      chapters: book.chapters ?? [],
      goal: { type: book.dailyGoal?.type ?? 'minutes', value: book.dailyGoal?.value ?? 20 },
      targetDate: book.targetDate,
      readingDays: user.settings.readingDays,
      pagesPerMinute: pace.pagesPerMinute,
      paceSource: pace.source,
      today,
      readToday: {
        minutes: Math.round(mine.reduce((s, r) => s + r.durationSec, 0) / 60),
        pages: mine.reduce((s, r) => s + r.pagesRead, 0),
      },
      restart: gap >= RESTART_AFTER_DAYS,
    });
  }
}
