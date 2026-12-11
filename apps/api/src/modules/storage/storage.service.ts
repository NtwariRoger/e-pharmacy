import { Global, Injectable, Logger, Module, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { createHash, createHmac, randomUUID } from 'node:crypto';
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { dirname, join, normalize, resolve, sep } from 'node:path';
import { safeEqualHex } from '../../common/crypto/crypto';
import { env } from '../../config/env';

export type Visibility = 'public' | 'private';

export interface StoredFile {
  key: string;
  mimeType: string;
  size: number;
  sha256: string;
  uploadedAt: Date;
}

const EXT: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'application/pdf': 'pdf' };

/**
 * Identify a file by its first bytes, never by the client-supplied name or Content-Type.
 * Only the formats we accept are recognised; anything else (HTML, SVG, executables...) is refused.
 */
export function sniffMime(buf: Buffer): string | null {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buf.length >= 12 && buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp';
  if (buf.length >= 5 && buf.subarray(0, 5).toString('ascii') === '%PDF-') return 'application/pdf';
  return null;
}

export interface UploadedBinary {
  buffer: Buffer;
  size: number;
  mimetype?: string;
  originalname?: string;
}

/**
 * Object storage with two drivers:
 *   s3    — AWS S3 (or any S3-compatible: Cloudflare R2, MinIO, Wasabi). Private objects use
 *           SSE (AES256) and are only reachable through short-lived presigned URLs.
 *   local — files under LOCAL_STORAGE_DIR, private ones served by GET /files/:token with an
 *           HMAC-signed, expiring token. For development and tests.
 */
@Injectable()
export class StorageService {
  private readonly logger = new Logger('Storage');
  private s3?: any;

  /** Validate an upload against an allow-list; returns the sniffed MIME type. */
  validate(file: UploadedBinary, allowed: readonly string[], maxBytes: number): string {
    if (!file?.buffer?.length) throw new UnprocessableEntityException({ code: 'FILE_EMPTY', message: 'The file is empty' });
    if (file.size > maxBytes) {
      throw new UnprocessableEntityException({ code: 'FILE_TOO_LARGE', message: `Files must be at most ${Math.round(maxBytes / 1024 / 1024)} MB` });
    }
    const mime = sniffMime(file.buffer);
    if (!mime || !allowed.includes(mime)) {
      throw new UnprocessableEntityException({ code: 'FILE_TYPE_NOT_ALLOWED', message: `Allowed file types: ${allowed.map((m) => EXT[m] ?? m).join(', ')}` });
    }
    return mime;
  }

  async put(visibility: Visibility, prefix: string, buffer: Buffer, mimeType: string): Promise<StoredFile> {
    const key = `${prefix.replace(/^\/+|\/+$/g, '')}/${randomUUID()}.${EXT[mimeType] ?? 'bin'}`;
    const sha256 = createHash('sha256').update(buffer).digest('hex');
    if (env().STORAGE_DRIVER === 's3') {
      const { PutObjectCommand } = await import('@aws-sdk/client-s3');
      await (await this.client()).send(
        new PutObjectCommand({
          Bucket: this.bucket(visibility),
          Key: key,
          Body: buffer,
          ContentType: mimeType,
          ServerSideEncryption: 'AES256',
          // Never render uploads inline as HTML in a browser context.
          ContentDisposition: 'inline',
          CacheControl: visibility === 'private' ? 'private, no-store' : 'public, max-age=31536000, immutable',
        }),
      );
    } else {
      const path = this.localPath(visibility, key);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, buffer);
    }
    return { key: `${visibility}:${key}`, mimeType, size: buffer.length, sha256, uploadedAt: new Date() };
  }

  async upload(visibility: Visibility, prefix: string, file: UploadedBinary, allowed: readonly string[], maxBytes: number) {
    const mime = this.validate(file, allowed, maxBytes);
    return this.put(visibility, prefix, file.buffer, mime);
  }

  /** Short-lived link to read a private object. */
  async signedUrl(storedKey: string, ttlSeconds = env().S3_SIGNED_URL_TTL_SECONDS): Promise<string> {
    const { visibility, key } = this.split(storedKey);
    if (visibility === 'public') return this.publicUrl(storedKey);
    if (env().STORAGE_DRIVER === 's3') {
      const { GetObjectCommand } = await import('@aws-sdk/client-s3');
      const { getSignedUrl } = await import('@aws-sdk/s3-request-presigner');
      return getSignedUrl(await this.client(), new GetObjectCommand({ Bucket: this.bucket('private'), Key: key }), { expiresIn: ttlSeconds });
    }
    const exp = Math.floor(Date.now() / 1000) + ttlSeconds;
    const payload = Buffer.from(JSON.stringify({ k: storedKey, e: exp })).toString('base64url');
    return `${env().API_URL}/${env().API_PREFIX}/files/${payload}.${this.sign(payload)}`;
  }

  publicUrl(storedKey: string): string {
    const { key } = this.split(storedKey);
    const e = env();
    if (e.STORAGE_DRIVER === 's3') {
      return e.S3_PUBLIC_BASE_URL ? `${e.S3_PUBLIC_BASE_URL.replace(/\/$/, '')}/${key}` : `https://${e.S3_BUCKET_PUBLIC}.s3.${e.S3_REGION}.amazonaws.com/${key}`;
    }
    return `${e.API_URL}/${e.API_PREFIX}/files/public/${key}`;
  }

  async delete(storedKey: string): Promise<void> {
    const { visibility, key } = this.split(storedKey);
    try {
      if (env().STORAGE_DRIVER === 's3') {
        const { DeleteObjectCommand } = await import('@aws-sdk/client-s3');
        await (await this.client()).send(new DeleteObjectCommand({ Bucket: this.bucket(visibility), Key: key }));
      } else {
        await unlink(this.localPath(visibility, key));
      }
    } catch (err) {
      this.logger.warn(`Delete ${storedKey} failed: ${(err as Error).message}`);
    }
  }

  /** Local driver: resolve a signed token to file bytes (GET /files/:token). */
  async readSigned(token: string): Promise<{ buffer: Buffer; mimeType: string }> {
    const [payload, sig] = token.split('.');
    if (!payload || !sig || !/^[a-f0-9]{64}$/.test(sig) || !safeEqualHex(sig, this.sign(payload))) {
      throw new NotFoundException({ code: 'FILE_NOT_FOUND', message: 'Link invalid or expired' });
    }
    const { k, e } = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as { k: string; e: number };
    if (e < Date.now() / 1000) throw new NotFoundException({ code: 'FILE_NOT_FOUND', message: 'Link invalid or expired' });
    const { visibility, key } = this.split(k);
    return this.readLocal(visibility, key);
  }

  async readPublicLocal(key: string) {
    return this.readLocal('public', key);
  }

  private async readLocal(visibility: Visibility, key: string) {
    try {
      const buffer = await readFile(this.localPath(visibility, key));
      return { buffer, mimeType: sniffMime(buffer) ?? 'application/octet-stream' };
    } catch {
      throw new NotFoundException({ code: 'FILE_NOT_FOUND', message: 'File not found' });
    }
  }

  private sign(payload: string) {
    return createHmac('sha256', env().TOKEN_HASH_SECRET).update(`file:${payload}`).digest('hex');
  }

  private split(storedKey: string): { visibility: Visibility; key: string } {
    const i = storedKey.indexOf(':');
    const visibility = storedKey.slice(0, i) as Visibility;
    if (i < 0 || (visibility !== 'public' && visibility !== 'private')) return { visibility: 'private', key: storedKey };
    return { visibility, key: storedKey.slice(i + 1) };
  }

  /** Path-traversal safe: the resolved path must stay under the storage root. */
  private localPath(visibility: Visibility, key: string): string {
    const root = resolve(env().LOCAL_STORAGE_DIR, visibility);
    const full = resolve(root, normalize(key));
    if (!full.startsWith(root + sep)) throw new NotFoundException({ code: 'FILE_NOT_FOUND', message: 'File not found' });
    return join(full);
  }

  private bucket(v: Visibility) {
    return v === 'public' ? env().S3_BUCKET_PUBLIC : env().S3_BUCKET_PRIVATE;
  }

  private async client() {
    if (!this.s3) {
      const { S3Client } = await import('@aws-sdk/client-s3');
      const e = env();
      this.s3 = new S3Client({
        region: e.S3_REGION,
        endpoint: e.S3_ENDPOINT,
        forcePathStyle: !!e.S3_ENDPOINT,
        credentials: e.S3_ACCESS_KEY_ID && e.S3_SECRET_ACCESS_KEY ? { accessKeyId: e.S3_ACCESS_KEY_ID, secretAccessKey: e.S3_SECRET_ACCESS_KEY } : undefined,
      });
    }
    return this.s3;
  }
}

@Global()
@Module({ providers: [StorageService], exports: [StorageService] })
export class StorageModule {}
