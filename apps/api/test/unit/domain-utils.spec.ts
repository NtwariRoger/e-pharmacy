import { Types } from 'mongoose';
import { toCsv } from '../../src/modules/admin/reports.service';
import { hmacSha256, safeCompare, verifyStripeSignature } from '../../src/modules/payments/gateways/signature';
import { checkInteractions } from '../../src/modules/prescriptions/interactions';
import { sniffMime } from '../../src/modules/storage/storage.service';

describe('checkInteractions', () => {
  it('flags a major interaction regardless of order and case', () => {
    const w = checkInteractions(['Ibuprofen', 'WARFARIN']);
    expect(w).toHaveLength(1);
    expect(w[0].severity).toBe('major');
  });

  it('checks the current order against purchase history', () => {
    expect(checkInteractions(['sertraline'], ['tramadol']).some((x) => x.severity === 'major')).toBe(true);
  });

  it('returns nothing for unrelated drugs', () => {
    expect(checkInteractions(['paracetamol', 'amoxicillin'])).toEqual([]);
  });

  it('reports therapeutic duplication (two NSAIDs)', () => {
    expect(checkInteractions(['ibuprofen', 'diclofenac']).length).toBeGreaterThan(0);
  });
});

describe('toCsv', () => {
  it('neutralises spreadsheet formulas and quotes special characters', () => {
    const csv = toCsv([{ name: '=HYPERLINK("http://evil")', note: 'a,b', n: 5 }]);
    const [header, row] = csv.split('\r\n');
    expect(header).toBe('name,note,n');
    expect(row.startsWith(`"'=HYPERLINK(""http://evil"")"`)).toBe(true);
    expect(row).toContain('"a,b"');
  });

  it('flattens nested objects and stringifies ObjectIds and dates', () => {
    const id = new Types.ObjectId();
    const csv = toCsv([{ _id: id, seller: { name: 'X' }, at: new Date('2026-01-01T00:00:00Z') }]);
    expect(csv).toContain('seller.name');
    expect(csv).toContain(id.toString());
    expect(csv).toContain('2026-01-01T00:00:00.000Z');
  });

  it('returns an empty string for no rows', () => {
    expect(toCsv([])).toBe('');
  });
});

describe('sniffMime', () => {
  it('recognises allowed file types by content, not by name', () => {
    expect(sniffMime(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe('image/jpeg');
    expect(sniffMime(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe('image/png');
    expect(sniffMime(Buffer.from('%PDF-1.7\n'))).toBe('application/pdf');
    expect(sniffMime(Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBP')]))).toBe('image/webp');
  });

  it('rejects anything else (HTML, scripts, executables)', () => {
    expect(sniffMime(Buffer.from('<html><script>alert(1)</script>'))).toBeNull();
    expect(sniffMime(Buffer.from('MZ\x90\x00'))).toBeNull();
    expect(sniffMime(Buffer.alloc(0))).toBeNull();
  });
});

describe('webhook signatures', () => {
  it('safeCompare is exact', () => {
    expect(safeCompare('abc', 'abc')).toBe(true);
    expect(safeCompare('abc', 'abd')).toBe(false);
    expect(safeCompare('abc', 'abcd')).toBe(false);
  });

  it('verifies a Stripe signature and rejects tampering and stale timestamps', () => {
    const secret = 'whsec_test';
    const body = Buffer.from(JSON.stringify({ id: 'evt_1' }));
    const ts = Math.floor(Date.now() / 1000);
    const sig = hmacSha256(secret, `${ts}.${body.toString()}`);
    expect(verifyStripeSignature(body, `t=${ts},v1=${sig}`, secret)).toBe(true);
    expect(verifyStripeSignature(Buffer.from('{"id":"evt_2"}'), `t=${ts},v1=${sig}`, secret)).toBe(false);
    const old = ts - 3600;
    const oldSig = hmacSha256(secret, `${old}.${body.toString()}`);
    expect(verifyStripeSignature(body, `t=${old},v1=${oldSig}`, secret)).toBe(false);
    expect(verifyStripeSignature(body, undefined, secret)).toBe(false);
  });
});
