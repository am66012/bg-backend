import { Controller, Get, Query } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { IsString, Matches, MaxLength, MinLength } from 'class-validator';
import { BookSearchService } from './book-search.service';

class SearchQuery {
  @IsString()
  @MinLength(2, { message: 'Type at least 2 letters' })
  @MaxLength(200)
  q!: string;
}

class DetailsQuery {
  @IsString()
  @Matches(/^(gb:[\w-]{4,40}|ol:OL\d+W(:OL\d+M)?)$/, { message: 'Unknown book id' })
  id!: string;
}

/** Find a book by title, author or ISBN and get everything needed to add it — no typing. */
@Controller('book-search')
export class BookSearchController {
  constructor(private readonly search: BookSearchService) {}

  /** GET /api/book-search?q= → { results } from Google Books + Open Library */
  @Get()
  @Throttle({ default: { ttl: 60_000, limit: 60 } })
  async find(@Query() { q }: SearchQuery) {
    return { results: await this.search.search(q) };
  }

  /** GET /api/book-search/details?id= → { book }: facts, contents, description, category, topics */
  @Get('details')
  @Throttle({ default: { ttl: 60_000, limit: 15 } })
  async details(@Query() { id }: DetailsQuery) {
    return { book: await this.search.details(id) };
  }
}
