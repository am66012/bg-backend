import { BadRequestException, Injectable } from '@nestjs/common';
import { AiService } from '../ai/ai.service';
import { BooksService } from '../books/books.service';
import { NOTE_TYPES, NoteDocument, NoteType } from './note.schema';
import { NotesService } from './notes.service';
import { ReviewOrganizedDto } from './notes.dto';

interface OrganizedAnswer {
  title?: string;
  organized?: string;
  rewritten?: boolean;
  type?: string;
  tags?: string[];
  addedContext?: string;
}

const SCHEMA = {
  type: 'OBJECT',
  properties: {
    title: { type: 'STRING', description: 'Short title, at most 8 words, in sentence case.' },
    organized: { type: 'STRING', description: "The reader's note made clearer. Markdown: one short line, or 2-5 '- ' bullets." },
    rewritten: { type: 'BOOLEAN', description: 'True if wording changed beyond spelling, grammar and punctuation.' },
    type: { type: 'STRING', enum: [...NOTE_TYPES] },
    tags: { type: 'ARRAY', items: { type: 'STRING' }, description: '1-4 lowercase topic tags, single words or short-hyphenated.' },
    addedContext: { type: 'STRING', description: 'Optional one or two sentences of general background, or an empty string.' },
  },
  required: ['title', 'organized', 'rewritten', 'type', 'tags', 'addedContext'],
};

const SYSTEM = `You organize a reader's quick notes from a non-fiction book. The reader typed them fast while reading.

"organized" is the reader's OWN note, tidied:
- Keep the meaning exactly. Fix spelling, grammar and punctuation, and add structure (a line, or "- " bullets for several points).
- Never add ideas, facts, examples, definitions, answers or opinions to "organized". If it isn't in the raw note, it doesn't go in "organized".
- A question stays a question: tidy its wording ("What are identity-based habits?"), never answer it in "organized", and type it "question".
- A quote stays word for word (only obvious typos fixed), type "quote".
- A single word or phrase stays short: just that term, tidied.
- Never invent a personal reflection or attribute a view to the reader that they didn't write.
- "rewritten" is true only if wording changed beyond spelling, grammar, punctuation and bullet formatting.

"addedContext" is optional general background (e.g. a plain definition, or a short answer to the reader's question):
- One or two sentences, general knowledge only.
- NEVER say or imply what this book, its author, or any chapter says, argues, discusses or emphasises. No "the author…", "the book…", "in this chapter…", no author names. You haven't read the book.
- Use "" when it wouldn't genuinely help.

Types: idea (a concept), definition (meaning of a term), question (something the reader wonders), reflection (personal thought or feeling), action (something to try or do), quote (words copied from the book).
Tags: 1-4 lowercase tags naming what THIS note is about. Reuse one of the reader's existing tags only if it clearly describes this note; never add a tag just because it exists. Never the book title as a tag.

Examples:
raw: "what is identity based habits??" → organized: "What are identity-based habits?", type: question, rewritten: false, addedContext: "Identity-based habits are usually described as habits built around the kind of person you want to be, rather than an outcome you want."
raw: "try: put running shoes by the door tonight" → organized: "Put my running shoes by the door tonight.", type: action, rewritten: false, addedContext: ""`;

@Injectable()
export class NotesAiService {
  constructor(
    private readonly ai: AiService,
    private readonly notes: NotesService,
    private readonly books: BooksService,
  ) {}

  /** Creates an AI-organized suggestion next to the raw note. The reader accepts, edits or rejects it. */
  async organize(userId: string, id: string): Promise<NoteDocument> {
    const note = await this.notes.get(userId, id);
    const book = note.bookId ? await this.books.get(userId, String(note.bookId)).catch(() => null) : null;
    const existingTags = (await this.notes.tags(userId)).slice(0, 30).map((t) => t.tag);

    const prompt = [
      book ? `Book: "${book.title}"${book.authors.length ? ` by ${book.authors.join(', ')}` : ''}${book.category ? ` (${book.category})` : ''}` : 'No book attached.',
      note.chapter ? `Chapter: ${note.chapter}` : null,
      note.page ? `Page: ${note.page}` : null,
      `Type the reader picked: ${note.type}`,
      existingTags.length ? `Reader's existing tags (reuse only if they truly fit): ${existingTags.join(', ')}` : null,
      `Raw note:\n"""\n${note.raw}\n"""`,
    ]
      .filter(Boolean)
      .join('\n');

    const { data } = await this.ai.json<OrganizedAnswer>({ system: SYSTEM, prompt, schema: SCHEMA });
    const organized = data.organized?.trim();
    if (!organized) throw new BadRequestException("The AI couldn't organize this note. Try again or keep it as is.");

    note.organizedTitle = data.title?.trim().slice(0, 120) || undefined;
    note.organized = organized.slice(0, 8000);
    note.aiContext = safeContext(data.addedContext, book?.authors ?? [], book?.title);
    note.suggestedType = NOTE_TYPES.includes(data.type as NoteType) ? (data.type as NoteType) : undefined;
    note.suggestedTags = normaliseTags(data.tags).slice(0, 4);
    note.rewritten = Boolean(data.rewritten);
    note.organizedStatus = 'suggested';
    note.organizedAt = new Date();
    return note.save();
  }

  /** Accept (optionally with the reader's edits) or reject the AI version. The raw note never changes. */
  async review(userId: string, id: string, dto: ReviewOrganizedDto): Promise<NoteDocument> {
    const note = await this.notes.get(userId, id);
    if (!note.organized) throw new BadRequestException('There is no AI version to review.');
    if (dto.action === 'reject') {
      note.organizedStatus = 'rejected';
      return note.save();
    }
    if (dto.organized !== undefined) {
      if (!dto.organized.trim()) throw new BadRequestException('The organized note is empty');
      note.organized = dto.organized.trim();
    }
    if (dto.organizedTitle !== undefined) note.organizedTitle = dto.organizedTitle.trim() || undefined;
    if (dto.keepContext === false) note.set('aiContext', undefined);
    if (dto.applySuggestions !== false) {
      if (note.suggestedType) note.type = note.suggestedType;
      if (note.suggestedTags?.length) note.tags = [...new Set([...note.tags, ...note.suggestedTags])].slice(0, 20);
    }
    note.organizedStatus = 'accepted';
    return note.save();
  }
}

/** Drops AI background that claims to know what the book or its author says. */
function safeContext(text: string | undefined, authors: string[], title?: string): string | undefined {
  const t = text?.trim();
  if (!t) return undefined;
  const lower = t.toLowerCase();
  const names = authors.flatMap((a) => a.toLowerCase().split(/\s+/)).filter((n) => n.length > 3);
  const claimsBook =
    /\b(the|this) (book|author|chapter|text)\b|\b(author|book) (says|argues|discusses|explains|emphasi[sz]es|describes)\b/i.test(t) ||
    names.some((n) => lower.includes(n)) ||
    (title ? lower.includes(title.toLowerCase()) : false);
  return claimsBook ? undefined : t.slice(0, 2000);
}

function normaliseTags(tags: unknown): string[] {
  if (!Array.isArray(tags)) return [];
  return [
    ...new Set(
      tags
        .filter((t): t is string => typeof t === 'string')
        .map((t) => t.trim().toLowerCase().replace(/^#/, '').replace(/\s+/g, '-'))
        .filter((t) => t && t.length <= 40),
    ),
  ];
}
