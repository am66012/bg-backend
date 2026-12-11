import { Global, Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { Book, BookSchema } from '../books/book.schema';
import { Note, NoteSchema } from '../notes/note.schema';
import { ReadingSession, ReadingSessionSchema } from '../sessions/session.schema';

/** Registers the reading models once, so any feature module can inject them. */
const models = MongooseModule.forFeature([
  { name: Book.name, schema: BookSchema },
  { name: ReadingSession.name, schema: ReadingSessionSchema },
  { name: Note.name, schema: NoteSchema },
]);

@Global()
@Module({
  imports: [models],
  exports: [models],
})
export class ModelsModule {}
