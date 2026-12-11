import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { CurrentUser } from '../auth/current-user.decorator';
import { ParseObjectIdPipe } from '../common/mongo';
import type { PublicUser } from '../users/user.schema';
import { CreateBookDto, ListBooksQuery, UpdateBookDto } from './books.dto';
import { BooksService, MAX_COVER_BYTES } from './books.service';

@Controller('books')
export class BooksController {
  constructor(private readonly books: BooksService) {}

  /** GET /api/books?status= → { books } */
  @Get()
  async list(@CurrentUser() user: PublicUser, @Query() q: ListBooksQuery) {
    const books = await this.books.list(user.id, q.status);
    return { books: books.map((b) => this.books.toClient(b)) };
  }

  /** GET /api/books/:id → { book } */
  @Get(':id')
  async get(@CurrentUser() user: PublicUser, @Param('id', ParseObjectIdPipe) id: string) {
    return { book: this.books.toClient(await this.books.get(user.id, id)) };
  }

  /** POST /api/books → { book } */
  @Post()
  async create(@CurrentUser() user: PublicUser, @Body() dto: CreateBookDto) {
    return { book: this.books.toClient(await this.books.create(user.id, dto)) };
  }

  /** PATCH /api/books/:id → { book } */
  @Patch(':id')
  async update(@CurrentUser() user: PublicUser, @Param('id', ParseObjectIdPipe) id: string, @Body() dto: UpdateBookDto) {
    return { book: this.books.toClient(await this.books.update(user.id, id, dto)) };
  }

  /** POST /api/books/:id/primary → { book } */
  @Post(':id/primary')
  @HttpCode(200)
  async primary(@CurrentUser() user: PublicUser, @Param('id', ParseObjectIdPipe) id: string) {
    return { book: this.books.toClient(await this.books.setPrimary(user.id, id)) };
  }

  /** POST /api/books/:id/cover (multipart, field "file") → { book } */
  @Post(':id/cover')
  @HttpCode(200)
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_COVER_BYTES, files: 1 } }))
  async cover(
    @CurrentUser() user: PublicUser,
    @Param('id', ParseObjectIdPipe) id: string,
    @UploadedFile() file: Express.Multer.File | undefined,
  ) {
    return { book: this.books.toClient(await this.books.setCover(user.id, id, file)) };
  }

  /** DELETE /api/books/:id/cover → { book } */
  @Delete(':id/cover')
  async removeCover(@CurrentUser() user: PublicUser, @Param('id', ParseObjectIdPipe) id: string) {
    return { book: this.books.toClient(await this.books.removeCover(user.id, id)) };
  }

  /** DELETE /api/books/:id → 204 (also deletes its sessions and notes) */
  @Delete(':id')
  @HttpCode(204)
  remove(@CurrentUser() user: PublicUser, @Param('id', ParseObjectIdPipe) id: string) {
    return this.books.remove(user.id, id);
  }
}
