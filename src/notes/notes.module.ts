import { Module } from '@nestjs/common';
import { BooksModule } from '../books/books.module';
import { NotesController } from './notes.controller';
import { NotesAiService } from './notes-ai.service';
import { NotesService } from './notes.service';
import { NotesWriterService } from './notes-writer.service';

@Module({
  imports: [BooksModule],
  controllers: [NotesController],
  providers: [NotesService, NotesAiService, NotesWriterService],
  exports: [NotesService],
})
export class NotesModule {}
