import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';
import { withJson } from '../common/mongo';

export const FOCUS = ['focused', 'distracted', 'interrupted'] as const;
export const SESSION_DIFFICULTY = ['easy', 'right', 'hard'] as const;
export const SESSION_SOURCES = ['timer', 'manual'] as const;

/**
 * One reading session the reader explicitly timed or logged. Only these count as reading time —
 * never time spent in the app. Also serves as the page-progress history.
 */
@Schema({ timestamps: true, collection: 'sessions' })
export class ReadingSession {
  @Prop({ type: Types.ObjectId, ref: 'User', required: true, index: true })
  userId!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: 'Book', required: true, index: true })
  bookId!: Types.ObjectId;

  @Prop({ required: true })
  startedAt!: Date;

  /** The reader's local calendar date of the session ("YYYY-MM-DD"), for days, weeks and streaks. */
  @Prop({ required: true, index: true })
  day!: string;

  @Prop({ required: true, min: 0 })
  durationSec!: number;

  /** Page the reader started from (the book's last finished page at the time). */
  @Prop({ required: true, min: 0 })
  startPage!: number;

  /** Last page finished in this session. */
  @Prop({ required: true, min: 0 })
  endPage!: number;

  @Prop({ required: true, min: 0 })
  pagesRead!: number;

  @Prop({ trim: true })
  chapter?: string;

  @Prop({ type: String, enum: FOCUS })
  focus?: (typeof FOCUS)[number];

  @Prop({ type: String, enum: SESSION_DIFFICULTY })
  difficulty?: (typeof SESSION_DIFFICULTY)[number];

  @Prop({ maxlength: 500 })
  reflection?: string;

  @Prop({ type: String, enum: SESSION_SOURCES, default: 'timer' })
  source!: (typeof SESSION_SOURCES)[number];

  /** Minutes the plan suggested for this session, to compare planned vs actual. */
  @Prop()
  plannedMinutes?: number;

  createdAt!: Date;
}

export type ReadingSessionDocument = HydratedDocument<ReadingSession>;
export const ReadingSessionSchema = withJson(SchemaFactory.createForClass(ReadingSession));
ReadingSessionSchema.index({ userId: 1, startedAt: -1 });
