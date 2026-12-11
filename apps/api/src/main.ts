import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module';
import { configureApp } from './bootstrap';
import { env } from './config/env';

async function main() {
  const cfg = env(); // validate configuration before anything else
  // rawBody: payment webhooks verify signatures over the exact bytes received (req.rawBody).
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { bufferLogs: false, rawBody: true });
  configureApp(app);
  await app.listen(cfg.PORT);
  const logger = new Logger('Bootstrap');
  logger.log(`RoPharma API listening on http://localhost:${cfg.PORT}/${cfg.API_PREFIX}`);
  if (cfg.SWAGGER_ENABLED) logger.log(`Swagger UI: http://localhost:${cfg.PORT}/docs`);
}

main().catch((err) => {
  // eslint-disable-next-line no-console
  console.error(err);
  process.exit(1);
});
