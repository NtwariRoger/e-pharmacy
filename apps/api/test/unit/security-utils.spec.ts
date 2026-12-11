import { Types } from 'mongoose';
import { applyBps } from '@ropharma/shared';
import { decrypt, encrypt, hmac, mask, randomNumericCode, safeEqualHex } from '../../src/common/crypto/crypto';
import { stripMongoOperators } from '../../src/common/middleware/sanitize.middleware';
import { cursorFilter, encodeCursor, toPage } from '../../src/common/pagination/cursor';

describe('crypto', () => {
  it('round-trips AES-256-GCM and uses a fresh IV each time', () => {
    const a = encrypt('JBSWY3DPEHPK3PXP');
    const b = encrypt('JBSWY3DPEHPK3PXP');
    expect(a).not.toEqual(b);
    expect(decrypt(a)).toBe('JBSWY3DPEHPK3PXP');
  });

  it('detects tampering', () => {
    const [v, iv, tag, ct] = encrypt('secret').split(':');
    const flipped = Buffer.from(ct, 'base64');
    flipped[0] ^= 0xff;
    expect(() => decrypt([v, iv, tag, flipped.toString('base64')].join(':'))).toThrow();
  });

  it('hmac is deterministic and compared in constant time', () => {
    expect(safeEqualHex(hmac('x'), hmac('x'))).toBe(true);
    expect(safeEqualHex(hmac('x'), hmac('y'))).toBe(false);
  });

  it('numeric codes have the requested length', () => {
    for (let i = 0; i < 50; i++) expect(randomNumericCode(6)).toMatch(/^\d{6}$/);
  });

  it('masks identifiers', () => {
    expect(mask('+250788123456')).toBe('*********3456');
  });
});

describe('stripMongoOperators', () => {
  it('removes $-prefixed and dotted keys at any depth', () => {
    const input = {
      identifier: { $ne: '' },
      password: 'x',
      nested: { ok: 1, 'a.b': 2, deeper: [{ $where: 'sleep(1000)', keep: true }] },
      ['__proto__']: { polluted: true },
    };
    const out = stripMongoOperators(input) as any;
    expect(out.identifier).toEqual({});
    expect(out.nested).toEqual({ ok: 1, deeper: [{ keep: true }] });
    expect(({} as any).polluted).toBeUndefined();
  });
});

describe('cursor pagination', () => {
  it('encodes and decodes a cursor into a range filter', () => {
    const row = { _id: new Types.ObjectId(), createdAt: new Date('2026-01-02T03:04:05Z') };
    const filter = cursorFilter(encodeCursor(row)) as any;
    expect(filter.$or[0].createdAt.$lt).toEqual(row.createdAt);
    expect(filter.$or[1]._id.$lt.toString()).toBe(row._id.toString());
  });

  it('rejects garbage cursors', () => {
    expect(() => cursorFilter('not-a-cursor')).toThrow();
  });

  it('returns nextCursor only when there are more rows', () => {
    const rows = [1, 2, 3].map((i) => ({ _id: new Types.ObjectId(), createdAt: new Date(2026, 0, i) }));
    expect(toPage(rows, 2).nextCursor).not.toBeNull();
    expect(toPage(rows, 3).nextCursor).toBeNull();
  });
});

describe('money', () => {
  it('applies basis points with integer rounding', () => {
    expect(applyBps(10_000, 1_000)).toBe(1_000); // 10 % of RWF 10,000
    expect(applyBps(1_999, 250)).toBe(50); // 2.5 % of 19.99 → 0.50
  });
});
