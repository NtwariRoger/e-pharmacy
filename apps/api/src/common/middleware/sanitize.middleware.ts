import { Injectable, NestMiddleware } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';

/**
 * NoSQL-injection defence in depth (the first line is Zod validation on every endpoint).
 *
 * Removes keys that start with "$" or contain "." from req.body and req.params, recursively,
 * so payloads like { "email": { "$gt": "" } } or { "role.$": ... } never reach a query.
 *
 * req.query needs no treatment: main.ts configures Express's "simple" query parser, which
 * never builds nested objects (?email[$ne]=x yields the literal key "email[$ne]").
 * (express-mongo-sanitize is not used because it is incompatible with Express 5's read-only req.query.)
 */
export function stripMongoOperators<T>(value: T, depth = 0): T {
  if (depth > 20 || value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) value[i] = stripMongoOperators(value[i], depth + 1);
    return value;
  }
  if (Buffer.isBuffer(value) || value instanceof Date) return value;
  for (const key of Object.keys(value as Record<string, unknown>)) {
    if (key.startsWith('$') || key.includes('.') || key === '__proto__' || key === 'constructor' || key === 'prototype') {
      delete (value as Record<string, unknown>)[key];
    } else {
      (value as Record<string, unknown>)[key] = stripMongoOperators((value as Record<string, unknown>)[key], depth + 1);
    }
  }
  return value;
}

@Injectable()
export class SanitizeMiddleware implements NestMiddleware {
  use(req: Request, _res: Response, next: NextFunction) {
    if (req.body && typeof req.body === 'object') stripMongoOperators(req.body);
    if (req.params && typeof req.params === 'object') stripMongoOperators(req.params);
    next();
  }
}
