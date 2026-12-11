import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { Book } from '../books/book.schema';
import { addDays, daysBetween, localDate, weekday, weekStart } from '../common/dates';
import { oid } from '../common/mongo';
import { Note } from '../notes/note.schema';
import { ReadingSession } from '../sessions/session.schema';
import type { PublicUser } from '../users/user.schema';

export type DayState = 'read' | 'rest' | 'missed' | 'today' | 'upcoming' | 'before';

export interface DayTotal {
  date: string;
  minutes: number;
  pages: number;
  sessions: number;
}

@Injectable()
export class AnalyticsService {
  constructor(
    @InjectModel(ReadingSession.name) private readonly sessions: Model<ReadingSession>,
    @InjectModel(Book.name) private readonly books: Model<Book>,
    @InjectModel(Note.name) private readonly notes: Model<Note>,
  ) {}

  today(user: PublicUser): string {
    return localDate(new Date(), user.settings.timezone);
  }

  /** Per-day totals from `from` to `to` inclusive (every day present, zeros included). */
  async daily(userId: string, from: string, to: string): Promise<DayTotal[]> {
    const rows = await this.sessions.aggregate<{ _id: string; sec: number; pages: number; n: number }>([
      { $match: { userId: oid(userId), day: { $gte: from, $lte: to } } },
      { $group: { _id: '$day', sec: { $sum: '$durationSec' }, pages: { $sum: '$pagesRead' }, n: { $sum: 1 } } },
    ]);
    const byDay = new Map(rows.map((r) => [r._id, r]));
    const out: DayTotal[] = [];
    for (let d = from; daysBetween(d, to) >= 0; d = addDays(d, 1)) {
      const r = byDay.get(d);
      out.push({ date: d, minutes: r ? Math.round(r.sec / 60) : 0, pages: r?.pages ?? 0, sessions: r?.n ?? 0 });
    }
    return out;
  }

  /** The forgiving week view (Monday–Sunday): rest days are planned, not gaps. */
  async week(user: PublicUser) {
    const today = this.today(user);
    const start = weekStart(today);
    const days = await this.daily(user.id, start, addDays(start, 6));
    const planned = user.settings.readingDays;
    // Days before your first session aren't missed: you hadn't started yet.
    const first = await this.sessions.findOne({ userId: oid(user.id) }, { day: 1 }).sort({ day: 1 }).exec();
    const startedOn = first?.day ?? today;
    const states = days.map((d) => ({ ...d, state: d.date < startedOn ? ('before' as DayState) : dayState(d, today, planned) }));
    const readingDays = states.filter((d) => d.state !== 'before' && planned.includes(weekday(d.date))).length;
    return {
      start,
      days: states,
      minutes: days.reduce((s, d) => s + d.minutes, 0),
      sessions: days.reduce((s, d) => s + d.sessions, 0),
      daysRead: days.filter((d) => d.sessions > 0).length,
      plannedDays: readingDays,
    };
  }

  /** Current and longest run of reading days. Days you don't plan to read neither count nor break it. */
  async streak(user: PublicUser): Promise<{ current: number; longest: number }> {
    const days: string[] = await this.sessions.distinct('day', { userId: oid(user.id) });
    if (!days.length) return { current: 0, longest: 0 };
    const read = new Set(days);
    const planned = user.settings.readingDays;
    const today = this.today(user);
    days.sort();

    let longest = 0;
    let run = 0;
    for (let d = days[0]; daysBetween(d, today) >= 0; d = addDays(d, 1)) {
      if (read.has(d)) run++;
      else if (planned.includes(weekday(d)) && d !== today) run = 0;
      longest = Math.max(longest, run);
    }

    let current = 0;
    let d = read.has(today) ? today : addDays(today, -1); // today isn't over yet
    for (let guard = 0; guard < 3650; guard++, d = addDays(d, -1)) {
      if (read.has(d)) current++;
      else if (planned.includes(weekday(d))) break;
      if (daysBetween(d, days[0]) > 0) break;
    }
    return { current, longest };
  }

  async summary(user: PublicUser) {
    const today = this.today(user);
    const firstWeek = addDays(weekStart(today), -7 * 11); // 12 weeks including this one
    const fromDaily = addDays(today, -89);
    const from = firstWeek < fromDaily ? firstWeek : fromDaily;
    const all = await this.daily(user.id, from, today);

    const weeks: { weekStart: string; minutes: number; sessions: number; daysRead: number }[] = [];
    for (let w = firstWeek; daysBetween(w, today) >= 0; w = addDays(w, 7)) {
      const span = all.filter((d) => d.date >= w && d.date <= addDays(w, 6));
      weeks.push({
        weekStart: w,
        minutes: span.reduce((s, d) => s + d.minutes, 0),
        sessions: span.reduce((s, d) => s + d.sessions, 0),
        daysRead: span.filter((d) => d.sessions > 0).length,
      });
    }

    const uid = oid(user.id);
    const [totalsAgg, perBookAgg, booksStarted, booksCompleted, notes, streak, week] = await Promise.all([
      this.sessions.aggregate<{ sec: number; pages: number; n: number; planned: number; plannedSec: number }>([
        { $match: { userId: uid } },
        {
          $group: {
            _id: null,
            sec: { $sum: '$durationSec' },
            pages: { $sum: '$pagesRead' },
            n: { $sum: 1 },
            planned: { $sum: { $ifNull: ['$plannedMinutes', 0] } },
            plannedSec: { $sum: { $cond: [{ $gt: ['$plannedMinutes', 0] }, '$durationSec', 0] } },
          },
        },
      ]),
      this.sessions.aggregate<{ _id: unknown; sec: number; pages: number; n: number }>([
        { $match: { userId: uid } },
        { $group: { _id: '$bookId', sec: { $sum: '$durationSec' }, pages: { $sum: '$pagesRead' }, n: { $sum: 1 } } },
        { $sort: { sec: -1 } },
        { $limit: 20 },
      ]),
      this.books.countDocuments({ userId: uid, startedAt: { $exists: true } }),
      this.books.countDocuments({ userId: uid, status: 'completed' }),
      this.notes.countDocuments({ userId: uid }),
      this.streak(user),
      this.week(user),
    ]);

    const titles = new Map(
      (await this.books.find({ _id: { $in: perBookAgg.map((b) => b._id) } }, { title: 1 }).exec()).map((b) => [b.id, b.title]),
    );
    const t = totalsAgg[0];
    const thisWeek = weeks[weeks.length - 1]?.minutes ?? 0;
    const lastWeek = weeks[weeks.length - 2]?.minutes ?? 0;

    return {
      today,
      totals: {
        minutes: t ? Math.round(t.sec / 60) : 0,
        sessions: t?.n ?? 0,
        pages: t?.pages ?? 0,
        avgSessionMinutes: t?.n ? Math.round(t.sec / 60 / t.n) : 0,
        booksStarted,
        booksCompleted,
        notes,
      },
      // Planned vs actual, for sessions that started from a plan.
      plannedVsActual: t?.planned ? { plannedMinutes: t.planned, actualMinutes: Math.round(t.plannedSec / 60) } : null,
      streak,
      week,
      weekChange: { thisWeek, lastWeek, delta: thisWeek - lastWeek },
      weeks,
      daily: all.filter((d) => d.date >= fromDaily),
      perBook: perBookAgg.map((b) => ({
        bookId: String(b._id),
        title: titles.get(String(b._id)) ?? 'Deleted book',
        minutes: Math.round(b.sec / 60),
        pages: b.pages,
        sessions: b.n,
      })),
    };
  }
}

function dayState(d: DayTotal, today: string, planned: number[]): DayState {
  if (d.sessions > 0) return 'read';
  if (d.date === today) return 'today';
  const isPlanned = planned.includes(weekday(d.date));
  if (d.date > today) return isPlanned ? 'upcoming' : 'rest';
  return isPlanned ? 'missed' : 'rest';
}
