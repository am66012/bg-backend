import { BadRequestException, Injectable, PipeTransform } from '@nestjs/common';
import { isValidObjectId, Schema, Types } from 'mongoose';

/** Clients see `id` (a string) instead of `_id`, never `__v` or the owner's `userId`. */
export function withJson<T extends Schema>(schema: T): T {
  schema.set('toJSON', {
    versionKey: false,
    transform: (_doc: unknown, ret: Record<string, unknown>) => {
      ret.id = String(ret._id);
      delete ret._id;
      delete ret.userId;
      return ret;
    },
  });
  return schema;
}

export const oid = (id: string) => new Types.ObjectId(id);

/** Validates a :id route param as a Mongo ObjectId. */
@Injectable()
export class ParseObjectIdPipe implements PipeTransform<string, string> {
  transform(value: string): string {
    if (!isValidObjectId(value)) throw new BadRequestException('Invalid id');
    return value;
  }
}

/** Escape user text for use inside a RegExp. */
export const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
