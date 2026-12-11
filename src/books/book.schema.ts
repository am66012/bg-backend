import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';
import { withJson } from '../common/mongo';

export const BOOK_STATUSES = ['want_to_read', 'reading', 'paused', 'completed'] as const;
export type BookStatus = (typeof BOOK_STATUSES)[number];

export const FAMILIARITY = ['new', 'some', 'familiar', 'expert'] as const;
export const DIFFICULTY = ['easy', 'moderate', 'hard'] as const;
export const FORMATS = ['print', 'ebook', 'other'] as const;
export const GOAL_TYPES = ['minutes', 'pages'] as const;

/** A chapter or section from the reader's table of contents. Page numbers only if the reader gave them. */
@Schema({ _id: false })
export class Chapter {
  @Prop({ required: true, trim: true, maxlength: 200 })
  title!: string;

  @Prop()
  startPage?: number;

  @Prop()
  endPage?: number;
}

@Schema({ _id: false })
export class DailyGoal {
  @Prop({ type: String, enum: GOAL_TYPES, default: 'minutes' })
  type!: (typeof GOAL_TYPES)[number];

  @Prop({ default: 20 })
  value!: number;
}

/**
 * A book in the reader's library, with their reading state and context.
 * (The spec's Book + UserBook: there is one reader per library, so they live together.)
 */
@Schema({ timestamps: true, collection: 'books' })
export class Book {
  @Prop({ type: Types.ObjectId, ref: 'User', required: true, index: true })
  userId!: Types.ObjectId;

  // ── Metadata
  @Prop({ required: true, trim: true, maxlength: 300 })
  title!: string;

  @Prop({ type: [String], default: [] })
  authors!: string[];

  @Prop({ trim: true })
  isbn?: string;

  @Prop({ trim: true })
  category?: string;

  @Prop({ trim: true })
  language?: string;

  @Prop({ trim: true })
  edition?: string;

  @Prop({ type: String, enum: FORMATS })
  format?: (typeof FORMATS)[number];

  @Prop({ maxlength: 5000 })
  description?: string;

  /** Main subjects of the book (from the AI book lookup, editable). */
  @Prop({ type: [String], default: [] })
  topics!: string[];

  @Prop({ required: true, min: 1 })
  totalPages!: number;

  @Prop({ type: [Chapter], default: [] })
  chapters!: Chapter[];

  /** Uploaded cover in R2 */
  @Prop()
  coverKey?: string;

  /** External cover image URL (e.g. from a metadata provider) */
  @Prop()
  coverUrl?: string;

  // ── Reading state
  @Prop({ type: String, enum: BOOK_STATUSES, default: 'want_to_read', index: true })
  status!: BookStatus;

  @Prop({ default: false })
  isPrimary!: boolean;

  /** 1 = low, 2 = normal, 3 = high */
  @Prop({ default: 2, min: 1, max: 3 })
  priority!: number;

  /** Last page finished (0 = not started). */
  @Prop({ default: 0, min: 0 })
  currentPage!: number;

  @Prop({ trim: true })
  currentChapter?: string;

  @Prop({ type: DailyGoal, default: () => ({}) })
  dailyGoal!: DailyGoal;

  /** "YYYY-MM-DD" in the reader's calendar */
  @Prop()
  targetDate?: string;

  @Prop()
  startedAt?: Date;

  @Prop()
  completedAt?: Date;

  // ── Reader context
  @Prop({ maxlength: 2000 })
  reason?: string;

  @Prop({ maxlength: 2000 })
  outcomes?: string;

  @Prop({ type: String, enum: FAMILIARITY })
  familiarity?: (typeof FAMILIARITY)[number];

  @Prop({ type: String, enum: DIFFICULTY })
  difficulty?: (typeof DIFFICULTY)[number];

  @Prop({ maxlength: 1000 })
  similarBooks?: string;

  @Prop({ maxlength: 1000 })
  interests?: string;

  @Prop({ maxlength: 1000 })
  stopReasons?: string;

  createdAt!: Date;
  updatedAt!: Date;
}

export type BookDocument = HydratedDocument<Book>;
export const BookSchema = withJson(SchemaFactory.createForClass(Book));
BookSchema.index({ userId: 1, isPrimary: -1, updatedAt: -1 });
