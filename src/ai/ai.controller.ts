import { Body, Controller, Get, HttpCode, Post } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsIn, IsInt, IsMongoId, IsOptional, IsString, Max, MaxLength, Min, MinLength } from 'class-validator';
import { CurrentUser } from '../auth/current-user.decorator';
import { BooksService } from '../books/books.service';
import type { PublicUser } from '../users/user.schema';
import { AiService } from './ai.service';
import { BookLookupService } from './book-lookup.service';

const MODES = {
  simple: 'Explain it simply, in a few short sentences.',
  beginner: 'Explain it for a complete beginner, assuming no background.',
  example: 'Give one concrete, real-world example that makes it click.',
  analogy: 'Explain it with one clear analogy.',
  define: 'Define the word or phrase as it is most likely used in this context. Give the definition first, then one short example sentence.',
  technical: 'Explain it in more technical depth, for someone who already understands the basics.',
  background: 'Give the background context needed to understand it.',
  deeper: 'The reader finds this too basic. Go deeper: give a more advanced view and why it matters.',
} as const;

class ExplainDto {
  @IsString()
  @MinLength(1)
  @MaxLength(500)
  text!: string;

  @IsOptional()
  @IsString()
  @MaxLength(4000)
  excerpt?: string;

  @IsOptional()
  @IsIn(Object.keys(MODES))
  mode?: keyof typeof MODES;

  @IsOptional()
  @IsMongoId()
  bookId?: string;
}

class BookLookupDto {
  @IsString()
  @MinLength(1)
  @MaxLength(300)
  title!: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  author?: string;

  @IsOptional()
  @IsString()
  @MaxLength(20)
  isbn?: string;
}

class BookContextDto {
  @IsString()
  @MinLength(1)
  @MaxLength(300)
  title!: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @IsString({ each: true })
  authors?: string[];

  @IsOptional()
  @IsString()
  @MaxLength(20)
  isbn?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  publisher?: string;

  @IsOptional()
  @IsString()
  @MaxLength(20)
  publishedDate?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(20000)
  pageCount?: number;

  /** The catalogue description, if the chosen metadata result had one. */
  @IsOptional()
  @IsString()
  @MaxLength(5000)
  description?: string;
}

const SYSTEM = `You are Bindgram's reading assistant. You help a reader understand a word, concept or passage from a non-fiction book they are reading on paper or in another app.
Rules:
- You do not have the book. Never claim to know what the book says, and never invent quotations, page numbers, chapter titles or summaries.
- If the reader pasted a passage, ground your answer in it and say so ("Based on the passage you pasted"). Anything beyond it is general background: label it that way.
- If there isn't enough context to answer reliably, say what's missing and ask for the relevant passage.
- Plain words for hard ideas. Don't talk down. No emoji. Keep it short: under 180 words unless asked for depth.
- Use simple Markdown (short paragraphs, occasional bullet list).`;

@Controller('ai')
export class AiController {
  constructor(
    private readonly ai: AiService,
    private readonly books: BooksService,
    private readonly lookup: BookLookupService,
  ) {}

  /** POST /api/ai/book-lookup → { candidates } from Google Books / Open Library (metadata, no AI) */
  @Post('book-lookup')
  @HttpCode(200)
  @Throttle({ default: { ttl: 60_000, limit: 20 } })
  async bookLookup(@Body() dto: BookLookupDto) {
    return { candidates: await this.lookup.candidates(dto.title, dto.author, dto.isbn) };
  }

  /** POST /api/ai/book-context → { context, model }: Gemini + Google Search for contents, description, topics */
  @Post('book-context')
  @HttpCode(200)
  @Throttle({ default: { ttl: 60_000, limit: 6 } })
  async bookContext(@Body() dto: BookContextDto) {
    const context = await this.lookup.context({ ...dto, authors: dto.authors ?? [] });
    return { context, model: this.ai.model };
  }

  /** GET /api/ai/status → { enabled, model } */
  @Get('status')
  status() {
    return { enabled: this.ai.enabled, model: this.ai.enabled ? this.ai.model : null };
  }

  /** POST /api/ai/explain → { answer, grounded, model } (labelled as AI in the UI) */
  @Post('explain')
  @HttpCode(200)
  @Throttle({ default: { ttl: 60_000, limit: 10 } })
  async explain(@CurrentUser() user: PublicUser, @Body() dto: ExplainDto) {
    const book = dto.bookId ? await this.books.get(user.id, dto.bookId) : null;
    const lines = [
      book ? `Book (metadata only): "${book.title}"${book.authors.length ? ` by ${book.authors.join(', ')}` : ''}` : null,
      book?.currentChapter ? `Reader's current chapter: ${book.currentChapter}` : null,
      book ? `Reader is at page ${book.currentPage} of ${book.totalPages}.` : null,
      book?.familiarity ? `Reader's familiarity with the subject: ${book.familiarity}.` : null,
      dto.excerpt ? `Passage the reader pasted:\n"""\n${dto.excerpt}\n"""` : 'The reader did not paste a passage.',
      `The reader asks about: ${dto.text}`,
      `Task: ${MODES[dto.mode ?? 'simple']}`,
    ].filter(Boolean);

    const answer = await this.ai.generate({ system: SYSTEM, prompt: lines.join('\n\n') });
    return { answer, grounded: Boolean(dto.excerpt), model: this.ai.model };
  }
}
