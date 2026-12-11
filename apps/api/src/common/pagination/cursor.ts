import { BadRequestException } from '@nestjs/common';
import { Types } from 'mongoose';

/**
 * Cursor pagination over (createdAt desc, _id desc). Unlike skip/limit, the cost does not grow
 * with the page number and items are never skipped or duplicated when new rows are inserted.
 *
 *   const filter = { ...base, ...cursorFilter(query.cursor) };
 *   const rows = await Model.find(filter).sort({ createdAt: -1, _id: -1 }).limit(limit + 1).lean();
 *   return toPage(rows, limit);
 *
 * Requires an index ending in { createdAt: -1 } on the filtered fields.
 */
export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

interface Cursorable {
  _id: Types.ObjectId;
  createdAt?: Date | null;
}

export function encodeCursor(row: Cursorable): string {
  return Buffer.from(`${(row.createdAt ?? new Date(0)).toISOString()}|${row._id.toString()}`).toString('base64url');
}

/** `dir` must match the sort: 'desc' for { createdAt: -1, _id: -1 } (default), 'asc' for oldest-first queues. */
export function cursorFilter(cursor?: string, dir: 'asc' | 'desc' = 'desc'): Record<string, unknown> {
  if (!cursor) return {};
  const [iso, id] = Buffer.from(cursor, 'base64url').toString('utf8').split('|');
  const date = new Date(iso ?? '');
  if (!id || !Types.ObjectId.isValid(id) || Number.isNaN(date.getTime())) {
    throw new BadRequestException({ code: 'INVALID_CURSOR', message: 'Invalid cursor' });
  }
  const oid = new Types.ObjectId(id);
  const op = dir === 'desc' ? '$lt' : '$gt';
  return { $or: [{ createdAt: { [op]: date } }, { createdAt: date, _id: { [op]: oid } }] };
}

/** Pass rows fetched with limit + 1. */
export function toPage<T extends Cursorable>(rows: T[], limit: number): Page<T> {
  const hasMore = rows.length > limit;
  const items = hasMore ? rows.slice(0, limit) : rows;
  return { items, nextCursor: hasMore ? encodeCursor(items[items.length - 1]) : null };
}
