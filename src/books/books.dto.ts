import { PartialType } from '@nestjs/mapped-types';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUrl,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { BOOK_STATUSES, DIFFICULTY, FAMILIARITY, FORMATS, GOAL_TYPES } from './book.schema';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
// '' (a cleared form field) becomes null, which the update clears; @IsOptional() skips validating null.
const emptyToNull = ({ value }: { value: unknown }) => (value === '' ? null : value);

export class ChapterDto {
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  title!: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  startPage?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  endPage?: number;
}

export class DailyGoalDto {
  @IsIn(GOAL_TYPES)
  type!: (typeof GOAL_TYPES)[number];

  @IsInt()
  @Min(1)
  @Max(600)
  value!: number;
}

export class CreateBookDto {
  @Transform(trim)
  @IsString()
  @MinLength(1, { message: 'Title is required' })
  @MaxLength(300)
  title!: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @IsString({ each: true })
  @MaxLength(120, { each: true })
  authors?: string[];

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(20)
  isbn?: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(80)
  category?: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(40)
  language?: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(80)
  edition?: string;

  @IsOptional()
  @Transform(emptyToNull)
  @IsIn(FORMATS)
  format?: (typeof FORMATS)[number];

  @IsOptional()
  @IsString()
  @MaxLength(5000)
  description?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(12)
  @IsString({ each: true })
  @MaxLength(80, { each: true })
  topics?: string[];

  @Type(() => Number)
  @IsInt({ message: 'Page count must be a whole number' })
  @Min(1, { message: 'Page count must be at least 1' })
  @Max(20000)
  totalPages!: number;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(300)
  @ValidateNested({ each: true })
  @Type(() => ChapterDto)
  chapters?: ChapterDto[];

  @IsOptional()
  @Transform(emptyToNull)
  @IsUrl({ protocols: ['https', 'http'], require_protocol: true })
  @MaxLength(1000)
  coverUrl?: string;

  @IsOptional()
  @IsIn(BOOK_STATUSES)
  status?: (typeof BOOK_STATUSES)[number];

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(3)
  priority?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  currentPage?: number;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  currentChapter?: string;

  @IsOptional()
  @ValidateNested()
  @Type(() => DailyGoalDto)
  dailyGoal?: DailyGoalDto;

  @IsOptional()
  @Transform(emptyToNull)
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'Target date must be YYYY-MM-DD' })
  targetDate?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  reason?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  outcomes?: string;

  @IsOptional()
  @Transform(emptyToNull)
  @IsIn(FAMILIARITY)
  familiarity?: (typeof FAMILIARITY)[number];

  @IsOptional()
  @Transform(emptyToNull)
  @IsIn(DIFFICULTY)
  difficulty?: (typeof DIFFICULTY)[number];

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  similarBooks?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  interests?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  stopReasons?: string;
}

export class UpdateBookDto extends PartialType(CreateBookDto) {}

export class ListBooksQuery {
  @IsOptional()
  @IsIn(BOOK_STATUSES)
  status?: (typeof BOOK_STATUSES)[number];
}
