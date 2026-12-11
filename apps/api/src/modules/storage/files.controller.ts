import { Controller, Get, Param, Res } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import type { Response } from 'express';
import { Public } from '../../common/auth/decorators';
import { StorageService } from './storage.service';

/**
 * Local storage driver only: serves files. Private files need a signed, expiring token issued
 * by StorageService.signedUrl() after an authorisation check; public files (product images) are open.
 */
@ApiExcludeController()
@Controller('files')
export class FilesController {
  constructor(private readonly storage: StorageService) {}

  @Public()
  @Get('public/*path')
  async publicFile(@Param('path') path: string | string[], @Res() res: Response) {
    const key = Array.isArray(path) ? path.join('/') : path;
    const f = await this.storage.readPublicLocal(key);
    this.send(res, f, 'public, max-age=86400');
  }

  @Public()
  @Get(':token')
  async privateFile(@Param('token') token: string, @Res() res: Response) {
    const f = await this.storage.readSigned(token);
    this.send(res, f, 'private, no-store');
  }

  private send(res: Response, f: { buffer: Buffer; mimeType: string }, cache: string) {
    res.setHeader('Content-Type', f.mimeType);
    res.setHeader('Cache-Control', cache);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox");
    res.setHeader('Content-Disposition', 'inline');
    res.end(f.buffer);
  }
}
