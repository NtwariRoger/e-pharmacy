import { applyDecorators, BadRequestException, PipeTransform } from '@nestjs/common';
import { ApiBody, ApiQuery } from '@nestjs/swagger';
import { ZodObject, ZodRawShape, ZodTypeAny } from 'zod';
import { zodToJsonSchema } from 'zod-to-json-schema';

/**
 * Validates and *transforms* input with a Zod schema (shared with the web app via
 * @ropharma/shared). Unknown keys are stripped (Zod's default), types are enforced, so an
 * attacker can't smuggle an object like { "$ne": "" } where a string is expected.
 */
export class ZodValidationPipe implements PipeTransform {
  constructor(private readonly schema: ZodTypeAny) {}

  transform(value: unknown) {
    const result = this.schema.safeParse(value ?? {});
    if (!result.success) {
      throw new BadRequestException({
        code: 'VALIDATION_FAILED',
        message: 'Some fields are invalid',
        errors: result.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      });
    }
    return result.data;
  }
}

/** Convert a Zod schema to an OpenAPI 3 schema object for Swagger. */
export function zodToOpenApi(schema: ZodTypeAny): Record<string, unknown> {
  // Cast: zod-to-json-schema's generic overloads hit TS's instantiation depth limit on large schemas.
  const json = (zodToJsonSchema as (s: unknown, o: unknown) => unknown)(schema, { target: 'openApi3', $refStrategy: 'none' }) as Record<string, unknown>;
  delete json.$schema;
  return json;
}

/** Document a JSON body in Swagger from its Zod schema. Pair with @Body(new ZodValidationPipe(schema)). */
export function ApiZodBody(schema: ZodTypeAny) {
  return applyDecorators(ApiBody({ schema: zodToOpenApi(schema) as any }));
}

/** Document query parameters in Swagger from a Zod object schema. */
export function ApiZodQuery(schema: ZodObject<ZodRawShape>) {
  const json = zodToOpenApi(schema) as { properties?: Record<string, any>; required?: string[] };
  const decorators = Object.entries(json.properties ?? {}).map(([name, prop]) =>
    ApiQuery({ name, required: json.required?.includes(name) ?? false, schema: prop }),
  );
  return applyDecorators(...decorators);
}
