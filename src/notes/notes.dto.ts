import { PartialType } from '@nestjs/mapped-types';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsMongoId,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { NOTE_TYPES } from './note.schema';

const emptyToNull = ({ value }: { value: unknown }) => (value === '' ? null : value);

export class CreateNoteDto {
  @IsString()
  @MinLength(1, { message: 'Write something first' })
  @MaxLength(5000)
  raw!: string;

  @IsOptional()
  @IsIn(NOTE_TYPES)
  type?: (typeof NOTE_TYPES)[number];

  /** null detaches the note from its book. */
  @IsOptional()
  @Transform(emptyToNull)
  @IsMongoId()
  bookId?: string | null;

  @IsOptional()
  @Transform(emptyToNull)
  @Type(() => Number)
  @IsInt()
  @Min(0)
  page?: number | null;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  chapter?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @MaxLength(40, { each: true })
  tags?: string[];

  @IsOptional()
  @IsBoolean()
  pinned?: boolean;

  /** "Make a note for me": the AI writes a study note from what was typed (in the background). */
  @IsOptional()
  @IsBoolean()
  generate?: boolean;
}

export class UpdateNoteDto extends PartialType(CreateNoteDto) {}

export class ListNotesQuery {
  /** Searches note text and tags. */
  @IsOptional()
  @IsString()
  @MaxLength(200)
  q?: string;

  @IsOptional()
  @IsMongoId()
  bookId?: string;

  @IsOptional()
  @IsIn(NOTE_TYPES)
  type?: (typeof NOTE_TYPES)[number];

  @IsOptional()
  @IsString()
  @MaxLength(40)
  tag?: string;

  @IsOptional()
  @Transform(({ value }) => value === 'true' || value === true)
  @IsBoolean()
  pinned?: boolean;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(500)
  limit?: number;
}

export class ReviewOrganizedDto {
  @IsIn(['accept', 'reject'])
  action!: 'accept' | 'reject';

  /** The reader's edit of the AI version (accept only). */
  @IsOptional()
  @IsString()
  @MaxLength(8000)
  organized?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  organizedTitle?: string;

  /** Apply the suggested type and tags (default true). */
  @IsOptional()
  @IsBoolean()
  applySuggestions?: boolean;

  /** Keep the AI background note (default true). */
  @IsOptional()
  @IsBoolean()
  keepContext?: boolean;
}
