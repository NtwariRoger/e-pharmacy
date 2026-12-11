import { INestApplication } from '@nestjs/common';
import { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import { env } from './config/env';

/**
 * HTTP hardening and wiring shared by main.ts and the e2e tests,
 * so tests exercise exactly the production configuration.
 */
export function configureApp(nestApp: INestApplication): void {
  const app = nestApp as NestExpressApplication;
  const cfg = env();

  // "simple" query parser: never builds nested objects from ?a[b]=c (NoSQL-injection defence).
  app.set('query parser', 'simple');
  if (cfg.TRUST_PROXY) app.set('trust proxy', 1); // behind one load balancer / ingress
  app.disable('x-powered-by');

  app.useBodyParser('json', { limit: '1mb' });
  app.useBodyParser('urlencoded', { limit: '1mb', extended: false });

  app.use(
    helmet({
      // The API serves JSON only (+ Swagger UI, which needs inline styles/scripts).
      contentSecurityPolicy: cfg.SWAGGER_ENABLED ? false : undefined,
      crossOriginResourcePolicy: { policy: 'same-site' },
    }),
  );
  app.use(cookieParser());
  app.enableCors({
    origin: cfg.CORS_ORIGINS.split(',').map((o) => o.trim()),
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Request-Id', 'X-Token-Transport', 'Idempotency-Key', 'X-Guest-Id', 'Accept-Language'],
    exposedHeaders: ['X-Request-Id'],
    maxAge: 600,
  });

  app.setGlobalPrefix(cfg.API_PREFIX, { exclude: ['health'] });
  app.enableShutdownHooks();

  if (cfg.SWAGGER_ENABLED) {
    const doc = new DocumentBuilder()
      .setTitle('RoPharma API')
      .setDescription(
        'Multi-vendor online pharmacy marketplace. Amounts are integers in the currency minor unit ' +
          '(RWF has none: 1500 = RWF 1,500). Authenticate with POST /auth/login and use the accessToken as Bearer.',
      )
      .setVersion('0.1.0')
      .addBearerAuth()
      .build();
    SwaggerModule.setup('docs', app, SwaggerModule.createDocument(app, doc), {
      jsonDocumentUrl: 'docs/openapi.json',
    });
  }
}
