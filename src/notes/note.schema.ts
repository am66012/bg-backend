import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';
import { withJson } from '../common/mongo';

export const NOTE_TYPES = ['idea', 'definition', 'question', 'reflection', 'action', 'quote'] as const;
export type NoteType = (typeof NOTE_TYPES)[number];

export const GENERATION_STATUSES = ['none', 'pending', 'ready', 'failed'] as const;
export type GenerationStatus = (typeof GENERATION_STATUSES)[number];

/** A study note the AI wrote from what the reader typed (a topic, a sentence or a page). */
@Schema({ _id: false })
export class GeneratedNote {
  @Prop({ required: true, maxlength: 160 })
  title!: string;

  /** One or two sentences: the idea in a nutshell. */
  @Prop({ maxlength: 600 })
  summary?: string;

  /** Markdown explanation. */
  @Prop({ maxlength: 8000 })
  explanation?: string;

  @Prop({ type: [String], default: [] })
  keyPoints!: string[];

  @Prop({ maxlength: 2000 })
  example?: string;

  @Prop({ maxlength: 1000 })
  analogy?: string;

  /** Mermaid source for a small diagram, when one helps. */
  @Prop({ maxlength: 3000 })
  diagram?: string;

  @Prop({ maxlength: 200 })
  diagramCaption?: string;

  /** Related terms to explore next. */
  @Prop({ type: [String], default: [] })
  related!: string[];

  /** Titles of the reader's earlier notes this one connects to. */
  @Prop({ type: [String], default: [] })
  connections!: string[];

  /** Self-check questions for revision. */
  @Prop({ type: [String], default: [] })
  questions!: string[];

  /** What the note was based on: a topic, the reader's sentence, or a chapter title from a page number. */
  @Prop({ type: String, enum: ['topic', 'excerpt', 'chapter', 'page'] })
  basis?: 'topic' | 'excerpt' | 'chapter' | 'page';

  /** Shown with the note: what it is and isn't based on. */
  @Prop({ maxlength: 300 })
  basisNote?: string;

  @Prop()
  model?: string;
}

/**
 * A quick note in the reader's own words. `raw` is never overwritten: any AI-organized version
 * lives beside it in `organized`, so the reader can always see what they actually wrote.
 */
@Schema({ timestamps: true, collection: 'notes' })
export class Note {
  @Prop({ type: Types.ObjectId, ref: 'User', required: true, index: true })
  userId!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: 'Book', index: true })
  bookId?: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: 'ReadingSession' })
  sessionId?: Types.ObjectId;

  @Prop({ type: String, enum: NOTE_TYPES, default: 'idea' })
  type!: NoteType;

  /** The reader's original words. */
  @Prop({ required: true, maxlength: 5000 })
  raw!: string;

  @Prop()
  page?: number;

  @Prop({ trim: true })
  chapter?: string;

  @Prop({ type: [String], default: [] })
  tags!: string[];

  @Prop({ default: false })
  pinned!: boolean;

  // ── AI-organized version. Always labelled, always editable, never replaces raw.
  @Prop()
  organizedTitle?: string;

  /** The reader's note restructured — only their own ideas, clearer. */
  @Prop({ maxlength: 8000 })
  organized?: string;

  /** Anything the AI added beyond the reader's words, kept apart and labelled as background. */
  @Prop({ maxlength: 2000 })
  aiContext?: string;

  /** Type and tags the AI suggested; applied only when the reader accepts. */
  @Prop({ type: String, enum: NOTE_TYPES })
  suggestedType?: NoteType;

  @Prop({ type: [String], default: undefined })
  suggestedTags?: string[];

  /** True when the AI changed wording beyond spelling and grammar. */
  @Prop()
  rewritten?: boolean;

  @Prop({ type: String, enum: ['none', 'suggested', 'accepted', 'rejected'], default: 'none' })
  organizedStatus!: 'none' | 'suggested' | 'accepted' | 'rejected';

  @Prop()
  organizedAt?: Date;

  // ── AI-written study note ("Make a note for me"). `raw` keeps exactly what the reader typed.
  @Prop({ type: GeneratedNote })
  generated?: GeneratedNote;

  @Prop({ type: String, enum: GENERATION_STATUSES, default: 'none' })
  generationStatus!: GenerationStatus;

  @Prop()
  generationStartedAt?: Date;

  @Prop({ maxlength: 300 })
  generationError?: string;

  createdAt!: Date;
  updatedAt!: Date;
}

export type NoteDocument = HydratedDocument<Note>;
export const NoteSchema = withJson(SchemaFactory.createForClass(Note));
NoteSchema.index({ userId: 1, pinned: -1, createdAt: -1 });
