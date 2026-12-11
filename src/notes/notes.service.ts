import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { BooksService } from '../books/books.service';
import { escapeRegex, oid } from '../common/mongo';
import { Note, NoteDocument } from './note.schema';
import { CreateNoteDto, ListNotesQuery, UpdateNoteDto } from './notes.dto';

@Injectable()
export class NotesService {
  constructor(
    @InjectModel(Note.name) private readonly notes: Model<Note>,
    private readonly books: BooksService,
  ) {}

  list(userId: string, q: ListNotesQuery = {}) {
    const filter: Record<string, unknown> = { userId: oid(userId) };
    if (q.bookId) filter.bookId = oid(q.bookId);
    if (q.type) filter.type = q.type;
    if (q.tag) filter.tags = q.tag.toLowerCase();
    if (q.pinned) filter.pinned = true;
    if (q.q?.trim()) {
      // Substring search: a personal library is small enough, and it finds partial words.
      const re = new RegExp(escapeRegex(q.q.trim()), 'i');
      filter.$or = [
        { raw: re },
        { organized: re },
        { organizedTitle: re },
        { tags: re },
        { chapter: re },
        { 'generated.title': re },
        { 'generated.summary': re },
        { 'generated.explanation': re },
      ];
    }
    return this.notes.find(filter).sort({ pinned: -1, createdAt: -1 }).limit(q.limit ?? 200).exec();
  }

  async get(userId: string, id: string): Promise<NoteDocument> {
    const note = await this.notes.findOne({ _id: oid(id), userId: oid(userId) }).exec();
    if (!note) throw new NotFoundException('Note not found');
    return note;
  }

  async create(userId: string, dto: CreateNoteDto): Promise<NoteDocument> {
    if (dto.bookId) await this.books.get(userId, dto.bookId); // must be the reader's own book
    return this.notes.create({
      userId: oid(userId),
      bookId: dto.bookId ? oid(dto.bookId) : undefined,
      type: dto.type ?? 'idea',
      raw: dto.raw.trim(),
      page: dto.page ?? undefined,
      chapter: dto.chapter?.trim() || undefined,
      tags: normaliseTags(dto.tags),
      pinned: dto.pinned ?? false,
    });
  }

  async update(userId: string, id: string, dto: UpdateNoteDto): Promise<NoteDocument> {
    const note = await this.get(userId, id);
    if (dto.bookId) await this.books.get(userId, dto.bookId);
    if (dto.raw !== undefined && dto.raw.trim() !== note.raw) {
      note.raw = dto.raw.trim();
      // The AI version described the old words: drop it rather than show something stale.
      for (const k of ['organized', 'organizedTitle', 'aiContext', 'suggestedType', 'suggestedTags', 'rewritten', 'organizedAt']) note.set(k, undefined);
      note.organizedStatus = 'none';
    }
    if (dto.type !== undefined) note.type = dto.type;
    if (dto.bookId !== undefined) note.set('bookId', dto.bookId ? oid(dto.bookId) : undefined);
    if (dto.page !== undefined) note.set('page', dto.page ?? undefined);
    if (dto.chapter !== undefined) note.set('chapter', dto.chapter.trim() || undefined);
    if (dto.tags !== undefined) note.tags = normaliseTags(dto.tags);
    if (dto.pinned !== undefined) note.pinned = dto.pinned;
    return note.save();
  }

  async remove(userId: string, id: string): Promise<void> {
    const note = await this.get(userId, id);
    await note.deleteOne();
  }

  /** All the reader's tags with counts, most used first. */
  async tags(userId: string): Promise<{ tag: string; count: number }[]> {
    return this.notes.aggregate<{ tag: string; count: number }>([
      { $match: { userId: oid(userId) } },
      { $unwind: '$tags' },
      { $group: { _id: '$tags', count: { $sum: 1 } } },
      { $sort: { count: -1, _id: 1 } },
      { $project: { _id: 0, tag: '$_id', count: 1 } },
    ]);
  }
}

function normaliseTags(tags: string[] | undefined): string[] {
  return [...new Set((tags ?? []).map((t) => t.trim().toLowerCase().replace(/^#/, '')).filter(Boolean))];
}
