import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { BooksService } from '../books/books.service';
import { localDate } from '../common/dates';
import { oid } from '../common/mongo';
import { Note } from '../notes/note.schema';
import type { PublicUser } from '../users/user.schema';
import { ReadingSession, ReadingSessionDocument } from './session.schema';
import { CreateSessionDto, ListSessionsQuery } from './sessions.dto';

/** Pages per minute assumed until the reader has logged a few sessions. */
export const DEFAULT_PAGES_PER_MINUTE = 0.6;

@Injectable()
export class SessionsService {
  constructor(
    @InjectModel(ReadingSession.name) private readonly sessions: Model<ReadingSession>,
    @InjectModel(Note.name) private readonly notes: Model<Note>,
    private readonly books: BooksService,
  ) {}

  /** Records a session and moves the book's bookmark to the end page. */
  async create(user: PublicUser, dto: CreateSessionDto) {
    const book = await this.books.get(user.id, dto.bookId);
    const startPage = Math.min(dto.startPage ?? book.currentPage, book.totalPages);
    const endPage = Math.min(dto.endPage, book.totalPages);
    if (endPage < startPage) {
      throw new BadRequestException(`You started at page ${startPage}. To move your bookmark back, edit the book's current page.`);
    }

    const startedAt = dto.startedAt ? new Date(dto.startedAt) : new Date(Date.now() - dto.durationSec * 1000);
    if (startedAt.getTime() > Date.now() + 5 * 60_000) throw new BadRequestException("A session can't start in the future");

    const session = await this.sessions.create({
      userId: oid(user.id),
      bookId: book._id,
      startedAt,
      day: localDate(startedAt, user.settings.timezone),
      durationSec: dto.durationSec,
      startPage,
      endPage,
      pagesRead: endPage - startPage,
      chapter: dto.chapter?.trim() || undefined,
      focus: dto.focus,
      difficulty: dto.difficulty,
      reflection: dto.reflection?.trim() || undefined,
      source: dto.source ?? 'timer',
      plannedMinutes: dto.plannedMinutes,
    });

    // Move the bookmark, and start/finish the book as needed.
    book.currentPage = endPage;
    if (dto.chapter?.trim()) book.currentChapter = dto.chapter.trim();
    if (book.status === 'want_to_read' || book.status === 'paused') book.status = 'reading';
    book.startedAt ??= startedAt;
    const finished = endPage >= book.totalPages && book.status !== 'completed';
    if (finished) {
      book.status = 'completed';
      book.completedAt = new Date();
      book.isPrimary = false;
    }
    await book.save();

    if (dto.noteIds?.length) {
      await this.notes
        .updateMany({ _id: { $in: dto.noteIds.map(oid) }, userId: oid(user.id) }, { $set: { sessionId: session._id } })
        .exec();
    }

    return { session, book: this.books.toClient(book), finished };
  }

  list(userId: string, q: ListSessionsQuery = {}) {
    const filter: Record<string, unknown> = { userId: oid(userId) };
    if (q.bookId) filter.bookId = oid(q.bookId);
    if (q.before) filter.startedAt = { $lt: new Date(q.before) };
    return this.sessions.find(filter).sort({ startedAt: -1 }).limit(q.limit ?? 50).exec();
  }

  /** Sessions on or after a local date (inclusive). */
  since(userId: string, fromDay: string) {
    return this.sessions.find({ userId: oid(userId), day: { $gte: fromDay } }).sort({ startedAt: 1 }).exec();
  }

  latest(userId: string, bookId?: string) {
    const filter: Record<string, unknown> = { userId: oid(userId) };
    if (bookId) filter.bookId = oid(bookId);
    return this.sessions.findOne(filter).sort({ startedAt: -1 }).exec();
  }

  /**
   * Observed pace in pages per minute: the book's own recent sessions if there are enough,
   * else all recent sessions, else a default. Ignores very short sessions, which skew it.
   */
  async pace(userId: string, bookId?: string): Promise<{ pagesPerMinute: number; source: 'book' | 'all' | 'default' }> {
    const sample = async (filter: Record<string, unknown>) => {
      const rows = await this.sessions
        .find({ userId: oid(userId), pagesRead: { $gt: 0 }, durationSec: { $gte: 180 }, ...filter })
        .sort({ startedAt: -1 })
        .limit(10)
        .exec();
      const pages = rows.reduce((s, r) => s + r.pagesRead, 0);
      const minutes = rows.reduce((s, r) => s + r.durationSec / 60, 0);
      return rows.length >= 2 && minutes > 0 ? pages / minutes : null;
    };
    if (bookId) {
      const own = await sample({ bookId: oid(bookId) });
      if (own) return { pagesPerMinute: clampPace(own), source: 'book' };
    }
    const all = await sample({});
    if (all) return { pagesPerMinute: clampPace(all), source: 'all' };
    return { pagesPerMinute: DEFAULT_PAGES_PER_MINUTE, source: 'default' };
  }

  /** Deletes a session. If it was the book's latest, the bookmark moves back to where it started. */
  async remove(userId: string, id: string): Promise<void> {
    const session = await this.sessions.findOne({ _id: oid(id), userId: oid(userId) }).exec();
    if (!session) throw new NotFoundException('Session not found');
    const latest = await this.latest(userId, String(session.bookId));
    if (latest && latest.id === session.id) {
      const book = await this.books.get(userId, String(session.bookId)).catch(() => null);
      if (book && book.currentPage === session.endPage) {
        book.currentPage = session.startPage;
        if (book.status === 'completed' && book.currentPage < book.totalPages) {
          book.status = 'reading';
          book.set('completedAt', undefined);
        }
        await book.save();
      }
    }
    await this.notes.updateMany({ sessionId: session._id }, { $unset: { sessionId: 1 } }).exec();
    await session.deleteOne();
  }
}

const clampPace = (p: number) => Math.min(5, Math.max(0.1, p));

export type { ReadingSessionDocument };
