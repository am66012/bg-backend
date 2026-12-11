import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { AiService } from '../ai/ai.service';
import { BookDocument } from '../books/book.schema';
import { BooksService } from '../books/books.service';
import { oid } from '../common/mongo';
import { GeneratedNote, Note, NoteDocument } from './note.schema';

interface Answer {
  title?: string;
  summary?: string;
  explanation?: string;
  keyPoints?: string[];
  example?: string;
  analogy?: string;
  diagram?: string;
  diagramCaption?: string;
  related?: string[];
  connections?: string[];
  questions?: string[];
  tags?: string[];
}

const STR = { type: 'STRING' };
const LIST = { type: 'ARRAY', items: STR };
const SCHEMA = {
  type: 'OBJECT',
  properties: {
    title: { ...STR, description: 'Short note title, sentence case, at most 8 words.' },
    summary: { ...STR, description: 'One or two plain sentences: the idea in a nutshell.' },
    explanation: { ...STR, description: 'Markdown, 150-300 words. Short paragraphs, "### " subheadings, "- " bullets, **bold** key terms.' },
    keyPoints: { ...LIST, description: '3-5 short takeaways.' },
    example: { ...STR, description: 'One concrete, real-world example. Markdown allowed.' },
    analogy: { ...STR, description: 'One short analogy, or "".' },
    diagram: { ...STR, description: 'Mermaid source for a small diagram that makes the idea clearer, or "" if a diagram would not help.' },
    diagramCaption: { ...STR, description: 'One-line caption for the diagram, or "".' },
    related: { ...LIST, description: '2-5 related terms or concepts worth exploring next.' },
    connections: { ...LIST, description: 'Titles from the list of earlier notes that this note genuinely connects to (exact titles), or [].' },
    questions: { ...LIST, description: '2-3 short self-check questions for revision.' },
    tags: { ...LIST, description: '1-4 lowercase topic tags.' },
  },
  required: ['title', 'summary', 'explanation', 'keyPoints', 'example', 'analogy', 'diagram', 'diagramCaption', 'related', 'connections', 'questions', 'tags'],
};

const SYSTEM = `You write study notes for someone reading a non-fiction book on paper or in another app.
They give you only a quick prompt: a topic ("LLM", "RAG"), a sentence they want to understand, or a page/chapter they're on.
You write the note they would have written if they had the time: clear, accurate, plain words, no fluff.

Honesty rules (very important):
- You do NOT have the book's text. Never quote it, never say what the book, author or a chapter "says", "argues" or "explains", and never invent page contents.
- Write about the concept itself, accurately and generally. Where it helps, relate it to the book's subject in general terms ("in a book about habits, this matters because…").
- If the prompt is a sentence from the book, explain that sentence — what it means and why it matters — without claiming context you don't have.
- If the prompt is only a chapter title, write about that subject and don't pretend to summarise the chapter.

Style: like a friend who explains well. No emoji. Don't talk down. Use the reader's language level from the book's subject.

Diagram rules (Mermaid). Only include one when it genuinely clarifies a process, structure, comparison or cycle:
- Start with "flowchart LR" or "flowchart TD" (preferred), or "sequenceDiagram", or "mindmap".
- Flowchart node ids are short letters/words with no spaces; every label in double quotes: A["Query"] --> B["Retriever"].
- 4-10 nodes, short labels (max 5 words), no special characters like parentheses or quotes inside labels, no styling, no HTML, no comments.
- Return the Mermaid source only, with no code fence. Use "" when no diagram helps.`;

const DIAGRAM_START = /^(flowchart\s+(TD|TB|LR|RL|BT)|graph\s+(TD|TB|LR|RL|BT)|sequenceDiagram|mindmap|timeline|stateDiagram(-v2)?|classDiagram)\b/;

/** How long a generation may run before it's treated as failed (e.g. the server restarted). */
export const GENERATION_TIMEOUT_MS = 8 * 60_000;

@Injectable()
export class NotesWriterService {
  private readonly logger = new Logger(NotesWriterService.name);

  constructor(
    @InjectModel(Note.name) private readonly notes: Model<Note>,
    private readonly ai: AiService,
    private readonly books: BooksService,
  ) {}

  get enabled() {
    return this.ai.enabled;
  }

  /** Marks the note as being written and writes it in the background. The reader keeps reading. */
  async start(note: NoteDocument): Promise<NoteDocument> {
    note.generationStatus = 'pending';
    note.generationStartedAt = new Date();
    note.set('generationError', undefined);
    await note.save();
    const id = note.id as string;
    const userId = String(note.userId);
    void this.write(userId, id).catch(async (err: Error) => {
      this.logger.warn(`Note ${id} failed: ${err.message}`);
      await this.notes
        .updateOne(
          { _id: oid(id), generationStatus: 'pending' },
          { $set: { generationStatus: 'failed', generationError: friendly(err) } },
        )
        .exec();
    });
    return note;
  }

  private async write(userId: string, id: string): Promise<void> {
    const note = await this.notes.findOne({ _id: oid(id), userId: oid(userId) }).exec();
    if (!note) return;
    const book = note.bookId ? await this.books.get(userId, String(note.bookId)).catch(() => null) : null;

    const input = parseInput(note.raw, note.page);
    const chapter = book && input.page ? chapterAt(book, input.page) : null;
    const page = input.page ?? note.page;

    let basis: GeneratedNote['basis'] = input.text ? (input.text.split(/\s+/).length > 10 ? 'excerpt' : 'topic') : chapter ? 'chapter' : 'page';
    let basisNote: string | undefined;
    if (!input.text && chapter) basisNote = `Written from the chapter title "${chapter}" — the AI hasn't read the page itself.`;
    if (!input.text && !chapter) {
      basis = 'page';
      basisNote = 'Only a page number was given and this book has no chapter page numbers, so this is general background on the book.';
    }

    // Earlier notes on this book, so the new one can connect to them and not repeat them.
    const earlier = book
      ? await this.notes
          .find({ userId: oid(userId), bookId: book._id, _id: { $ne: note._id } }, { raw: 1, generated: 1 })
          .sort({ createdAt: -1 })
          .limit(40)
          .exec()
      : [];
    const earlierTitles = earlier.map((n) => n.generated?.title ?? n.raw.slice(0, 60)).filter(Boolean);

    const prompt = [
      book
        ? `Book: "${book.title}"${book.authors.length ? ` by ${book.authors.join(', ')}` : ''}${book.category ? ` — ${book.category}` : ''}`
        : 'No book attached: write a general study note.',
      book?.topics?.length ? `Book's main topics: ${book.topics.join(', ')}` : null,
      book?.description ? `About the book (catalogue description): ${book.description.slice(0, 700)}` : null,
      chapter ? `The reader is in the chapter titled: "${chapter}"` : book?.currentChapter ? `Reader's current chapter: ${book.currentChapter}` : null,
      page ? `Page: ${page}` : null,
      earlierTitles.length ? `Reader's earlier notes on this book (titles):\n${earlierTitles.map((t) => `- ${t}`).join('\n')}` : null,
      input.text
        ? `What the reader typed:\n"""\n${input.text}\n"""\n${basis === 'excerpt' ? 'This looks like a sentence or passage they want explained.' : 'This is a topic or term to write a note about.'}`
        : chapter
          ? `The reader only gave a page number. Write a study note on the subject of the chapter "${chapter}".`
          : `The reader only gave a page number and there's no chapter information. Write a short orientation note on the book's main subject, and say plainly in the summary that it isn't about the specific page.`,
    ]
      .filter(Boolean)
      .join('\n\n');

    const { data } = await this.ai.json<Answer>({ system: SYSTEM, prompt, schema: SCHEMA, temperature: 0.4, maxOutputTokens: 3000, patient: true });
    if (!data.title?.trim() || !data.explanation?.trim()) throw new Error('The AI returned an empty note');

    const fresh = await this.notes.findOne({ _id: oid(id), userId: oid(userId) }).exec();
    if (!fresh || fresh.generationStatus !== 'pending') return; // deleted or edited meanwhile

    const earlierSet = new Set(earlierTitles.map((t) => t.toLowerCase()));
    fresh.generated = {
      title: data.title.trim().slice(0, 160),
      summary: clean(data.summary, 600),
      explanation: clean(data.explanation, 8000),
      keyPoints: list(data.keyPoints, 6, 300),
      example: clean(data.example, 2000),
      analogy: clean(data.analogy, 1000),
      diagram: cleanDiagram(data.diagram),
      diagramCaption: clean(data.diagramCaption, 200),
      related: list(data.related, 6, 80),
      connections: list(data.connections, 5, 160).filter((c) => earlierSet.has(c.toLowerCase())),
      questions: list(data.questions, 4, 300),
      basis,
      basisNote,
      model: this.ai.model,
    };
    if (!fresh.generated.diagram) fresh.generated.diagramCaption = undefined;
    if (page && !fresh.page) fresh.page = page;
    if (chapter && !fresh.chapter) fresh.chapter = chapter;
    fresh.tags = [...new Set([...fresh.tags, ...list(data.tags, 4, 40).map((t) => t.toLowerCase().replace(/^#/, '').replace(/\s+/g, '-'))])];
    fresh.generationStatus = 'ready';
    fresh.set('generationError', undefined);
    await fresh.save();
  }
}

/** "p. 45", "page 45", "45", or "p45 habit loop" → page and/or text. */
function parseInput(raw: string, notePage?: number): { text?: string; page?: number } {
  const t = raw.trim();
  const m = /^(?:p\.?|pg\.?|page)?\s*(\d{1,5})(?:\s*[-:,–]\s*|\s+)?(.*)$/i.exec(t);
  if (m && (/^(p|pg|page)/i.test(t) || /^\d{1,5}$/.test(t))) {
    const rest = m[2]?.trim();
    return { page: Number(m[1]), text: rest || undefined };
  }
  return { text: t, page: notePage };
}

function chapterAt(book: BookDocument, page: number): string | null {
  const paged = (book.chapters ?? []).filter((c) => c.startPage).sort((a, b) => (a.startPage ?? 0) - (b.startPage ?? 0));
  let found: string | null = null;
  for (const c of paged) if ((c.startPage as number) <= page) found = c.title;
  return found;
}

function clean(s: unknown, max: number): string | undefined {
  return typeof s === 'string' && s.trim() ? s.trim().slice(0, max) : undefined;
}

function list(v: unknown, n: number, max: number): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && Boolean(x.trim())).map((x) => x.trim().slice(0, max)).slice(0, n) : [];
}

/** Keeps a diagram only if it looks like Mermaid we can render. */
function cleanDiagram(src: unknown): string | undefined {
  if (typeof src !== 'string') return undefined;
  const code = src.replace(/^```(?:mermaid)?\s*/i, '').replace(/```\s*$/, '').trim();
  if (!code || !DIAGRAM_START.test(code) || code.length > 3000) return undefined;
  if (/<script|javascript:|click\s+\w+/i.test(code)) return undefined;
  return code;
}

function friendly(err: Error): string {
  const m = err.message || '';
  if (/busy|quota|unavailable/i.test(m)) return 'The AI is busy right now. Try again in a minute.';
  return "The note couldn't be written. Try again.";
}
