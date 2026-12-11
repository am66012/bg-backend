import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsDateString,
  IsIn,
  IsInt,
  IsMongoId,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { FOCUS, SESSION_DIFFICULTY, SESSION_SOURCES } from './session.schema';

const emptyToUndefined = ({ value }: { value: unknown }) => (value === '' || value === null ? undefined : value);

export class CreateSessionDto {
  @IsMongoId()
  bookId!: string;

  /** When reading started. Defaults to now minus the duration. */
  @IsOptional()
  @IsDateString()
  startedAt?: string;

  /** Seconds actually spent reading (pauses excluded). Up to 12 hours. */
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(12 * 3600)
  durationSec!: number;

  /** Defaults to the book's current page. */
  @IsOptional()
  @IsInt()
  @Min(0)
  startPage?: number;

  @Type(() => Number)
  @IsInt({ message: 'Enter the page you stopped at' })
  @Min(0)
  endPage!: number;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  chapter?: string;

  @IsOptional()
  @Transform(emptyToUndefined)
  @IsIn(FOCUS)
  focus?: (typeof FOCUS)[number];

  @IsOptional()
  @Transform(emptyToUndefined)
  @IsIn(SESSION_DIFFICULTY)
  difficulty?: (typeof SESSION_DIFFICULTY)[number];

  @IsOptional()
  @IsString()
  @MaxLength(500)
  reflection?: string;

  @IsOptional()
  @IsIn(SESSION_SOURCES)
  source?: (typeof SESSION_SOURCES)[number];

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(600)
  plannedMinutes?: number;

  /** Notes captured during the session, to link to it. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @IsMongoId({ each: true })
  noteIds?: string[];
}

export class ListSessionsQuery {
  @IsOptional()
  @IsMongoId()
  bookId?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number;

  /** ISO date: only sessions that started before it (paging). */
  @IsOptional()
  @IsDateString()
  before?: string;
}
