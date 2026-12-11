import { BadRequestException } from '@nestjs/common';
import { Types } from 'mongoose';

/**
 * Keyset (cursor) pagination for an arbitrary single sort field + _id tie-breaker,
 * e.g. price ascending: sort { price: 1, _id: 1 }, next page = rows after (lastPrice, lastId).
 *
 * Cost stays constant on page 500 (no skip), and pages never repeat or skip items when
 * products are added between requests.
 */
type SortValue = number | Date | null;

export function encodeSortCursor(value: SortValue, id: Types.ObjectId): string {
  const v = value instanceof Date ? { d: value.toISOString() } : value;
  return Buffer.from(JSON.stringify({ v, id: id.toString() })).toString('base64url');
}

export function sortCursorFilter(field: string, dir: 1 | -1, cursor?: string): Record<string, unknown> {
  if (!cursor) return {};
  let parsed: { v: unknown; id: string };
  try {
    parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
  } catch {
    throw invalid();
  }
  if (!parsed || typeof parsed.id !== 'string' || !Types.ObjectId.isValid(parsed.id)) throw invalid();

  let value: SortValue;
  if (typeof parsed.v === 'number' || parsed.v === null) value = parsed.v;
  else if (parsed.v && typeof parsed.v === 'object' && typeof (parsed.v as { d?: unknown }).d === 'string') {
    value = new Date((parsed.v as { d: string }).d);
    if (Number.isNaN(value.getTime())) throw invalid();
  } else throw invalid();

  const id = new Types.ObjectId(parsed.id);
  const op = dir === 1 ? '$gt' : '$lt';
  return { $or: [{ [field]: { [op]: value } }, { [field]: value, _id: { [op]: id } }] };
}

/** Offset cursor for relevance-ranked search results (bounded to the first 1,000 hits). */
export function encodeOffsetCursor(offset: number): string {
  return Buffer.from(`o:${offset}`).toString('base64url');
}

export function decodeOffsetCursor(cursor?: string): number {
  if (!cursor) return 0;
  const m = /^o:(\d{1,4})$/.exec(Buffer.from(cursor, 'base64url').toString('utf8'));
  if (!m) throw invalid();
  const offset = Number(m[1]);
  if (offset > 1000) throw new BadRequestException({ code: 'SEARCH_TOO_DEEP', message: 'Refine your search to see more results' });
  return offset;
}

function invalid() {
  return new BadRequestException({ code: 'INVALID_CURSOR', message: 'Invalid cursor' });
}
