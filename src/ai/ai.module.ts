import { Global, Module } from '@nestjs/common';
import { BooksModule } from '../books/books.module';
import { AiController } from './ai.controller';
import { AiService } from './ai.service';
import { BookLookupService } from './book-lookup.service';
import { BookSearchController } from './book-search.controller';
import { BookSearchService } from './book-search.service';

@Global()
@Module({
  imports: [BooksModule],
  controllers: [AiController, BookSearchController],
  providers: [AiService, BookLookupService, BookSearchService],
  exports: [AiService],
})
export class AiModule {}
