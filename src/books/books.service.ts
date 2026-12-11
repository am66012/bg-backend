import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { oid } from '../common/mongo';
import { Note } from '../notes/note.schema';
import { ReadingSession } from '../sessions/session.schema';
import { StorageService } from '../storage/storage.service';
import { Book, BookDocument, BookStatus } from './book.schema';
import { ChapterDto, CreateBookDto, UpdateBookDto } from './books.dto';

const COVER_TYPES: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
export const MAX_COVER_BYTES = 5 * 1024 * 1024;

/** How much the app knows about the book's structure (shown so plans never over-claim). */
export type ContextLevel = 'basic' | 'improved' | 'detailed';

@Injectable()
export class BooksService {
  constructor(
    @InjectModel(Book.name) private readonly books: Model<Book>,
    @InjectModel(ReadingSession.name) private readonly sessions: Model<ReadingSession>,
    @InjectModel(Note.name) private readonly notes: Model<Note>,
    private readonly storage: StorageService,
  ) {}

  /** JSON for clients: resolved cover URL, progress and context completeness. */
  toClient(book: BookDocument) {
    const json = book.toJSON() as unknown as Record<string, unknown>;
    const pct = book.totalPages ? Math.min(1, book.currentPage / book.totalPages) : 0;
    delete json.coverKey;
    return {
      ...json,
      cover: this.storage.url(book.coverKey) ?? book.coverUrl ?? null,
      progress: Math.round(pct * 1000) / 1000,
      contextLevel: this.contextLevel(book),
    };
  }

  contextLevel(book: Book): ContextLevel {
    const hasPagedChapters = book.chapters?.some((c) => c.startPage);
    if (book.chapters?.length && hasPagedChapters) return 'detailed';
    if (book.description || book.category || book.chapters?.length) return 'improved';
    return 'basic';
  }

  list(userId: string, status?: BookStatus) {
    const filter: Record<string, unknown> = { userId: oid(userId) };
    if (status) filter.status = status;
    return this.books.find(filter).sort({ isPrimary: -1, updatedAt: -1 }).exec();
  }

  async get(userId: string, id: string): Promise<BookDocument> {
    const book = await this.books.findOne({ _id: oid(id), userId: oid(userId) }).exec();
    if (!book) throw new NotFoundException('Book not found');
    return book;
  }

  findPrimary(userId: string) {
    return this.books.findOne({ userId: oid(userId), isPrimary: true }).exec();
  }

  async create(userId: string, dto: CreateBookDto): Promise<BookDocument> {
    const book = new this.books({ userId: oid(userId) });
    this.apply(book, dto);
    if (!book.status) book.status = 'want_to_read';
    this.applyStatusDates(book);
    // The first book you add becomes your primary book.
    const hasPrimary = await this.books.exists({ userId: oid(userId), isPrimary: true });
    if (!hasPrimary && book.status !== 'completed') book.isPrimary = true;
    return book.save();
  }

  async update(userId: string, id: string, dto: UpdateBookDto): Promise<BookDocument> {
    const book = await this.get(userId, id);
    const prevStatus = book.status;
    this.apply(book, dto);
    if (book.status !== prevStatus) this.applyStatusDates(book);
    return book.save();
  }

  /** Marks one book as primary and clears the flag on every other book. */
  async setPrimary(userId: string, id: string): Promise<BookDocument> {
    const book = await this.get(userId, id);
    await this.books.updateMany({ userId: oid(userId), _id: { $ne: book._id } }, { $set: { isPrimary: false } }).exec();
    book.isPrimary = true;
    if (book.status === 'want_to_read' || book.status === 'paused') {
      book.status = 'reading';
      this.applyStatusDates(book);
    }
    return book.save();
  }

  /** Deletes the book with its sessions and notes. */
  async remove(userId: string, id: string): Promise<void> {
    const book = await this.get(userId, id);
    await Promise.all([
      this.sessions.deleteMany({ userId: oid(userId), bookId: book._id }).exec(),
      this.notes.deleteMany({ userId: oid(userId), bookId: book._id }).exec(),
    ]);
    await book.deleteOne();
    await this.storage.remove(book.coverKey);
  }

  async setCover(userId: string, id: string, file: Express.Multer.File | undefined): Promise<BookDocument> {
    if (!file) throw new BadRequestException('Choose an image to upload');
    const ext = COVER_TYPES[file.mimetype];
    if (!ext) throw new BadRequestException('Covers must be JPEG, PNG or WebP');
    if (file.size > MAX_COVER_BYTES) throw new BadRequestException('Covers must be 5 MB or smaller');
    const book = await this.get(userId, id);
    const key = await this.storage.upload(`covers/${userId}`, file.buffer, file.mimetype, ext);
    const old = book.coverKey;
    book.coverKey = key;
    await book.save();
    await this.storage.remove(old);
    return book;
  }

  async removeCover(userId: string, id: string): Promise<BookDocument> {
    const book = await this.get(userId, id);
    const old = book.coverKey;
    book.set('coverKey', undefined);
    book.set('coverUrl', undefined);
    await book.save();
    await this.storage.remove(old);
    return book;
  }

  /** Copies DTO fields onto the document. `null` clears a field; `undefined` leaves it alone. */
  private apply(book: BookDocument, dto: UpdateBookDto) {
    for (const [key, value] of Object.entries(dto)) {
      if (value === undefined) continue;
      if (key === 'chapters') book.chapters = normaliseChapters(value as ChapterDto[]);
      else if (key === 'authors') book.authors = (value as string[]).map((a) => a.trim()).filter(Boolean);
      else if (key === 'topics') book.topics = [...new Set((value as string[]).map((t) => t.trim()).filter(Boolean))];
      else book.set(key, value === null ? undefined : value);
    }
    if (book.totalPages && book.currentPage > book.totalPages) book.currentPage = book.totalPages;
  }

  private applyStatusDates(book: BookDocument) {
    if (book.status === 'reading' && !book.startedAt) book.startedAt = new Date();
    if (book.status === 'completed') {
      book.completedAt ??= new Date();
      book.isPrimary = false;
    } else {
      book.set('completedAt', undefined);
    }
  }
}

/** Trims titles and fills in end pages from the next chapter's start, when the reader gave start pages. */
function normaliseChapters(chapters: ChapterDto[]): ChapterDto[] {
  const list = chapters.map((c) => ({ title: c.title.trim(), startPage: c.startPage, endPage: c.endPage })).filter((c) => c.title);
  list.forEach((c, i) => {
    const next = list[i + 1];
    if (c.startPage && !c.endPage && next?.startPage && next.startPage > c.startPage) c.endPage = next.startPage - 1;
  });
  return list;
}
