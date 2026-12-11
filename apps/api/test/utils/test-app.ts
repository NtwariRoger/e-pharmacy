import { INestApplication } from '@nestjs/common';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { randomBytes } from 'node:crypto';
import { Connection, Model, Types } from 'mongoose';
import request from 'supertest';
import { Role } from '@ropharma/shared';
import { AppModule } from '../../src/app.module';
import { configureApp } from '../../src/bootstrap';
import { resetEnvCache } from '../../src/config/env';
import { ModelName } from '../../src/database/model-names';
import { PasswordService } from '../../src/modules/auth/password.service';

export const API = '/api/v1';
export const PASSWORD = 'Str0ngPassw0rd!';

export interface TestApp {
  app: INestApplication;
  connection: Connection;
  model<T = any>(name: ModelName): Model<T>;
  http: () => ReturnType<typeof request>;
  createUser(role: Role, overrides?: Record<string, unknown>): Promise<{ id: string; email: string; token: string }>;
  close(): Promise<void>;
}

/** Boots the real AppModule against a fresh database on the in-memory replica set. */
export async function createTestApp(): Promise<TestApp> {
  process.env.MONGODB_DB_NAME = `test_${randomBytes(6).toString('hex')}`;
  resetEnvCache();

  const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
  const app = moduleRef.createNestApplication({ logger: ['error'], rawBody: true });
  configureApp(app);
  await app.init();

  const connection = app.get<Connection>(getConnectionToken());
  // Make sure unique/TTL/geo indexes exist before tests rely on them.
  await Promise.all(Object.values(connection.models).map((m) => m.init()));

  const model = <T>(name: ModelName) => app.get<Model<T>>(getModelToken(name));
  const http = () => request(app.getHttpServer());
  const passwords = app.get(PasswordService);

  let n = 0;
  return {
    app,
    connection,
    model,
    http,
    async createUser(role, overrides = {}) {
      n += 1;
      const email = `${role}${n}@test.rw`;
      const user = await model(ModelName.User).create({
        firstName: role,
        lastName: `User${n}`,
        email,
        passwordHash: await passwords.hash(PASSWORD),
        role,
        sellerId: role === Role.PHARMACIST || role === Role.SELLER ? new Types.ObjectId() : undefined,
        ...overrides,
      });
      const res = await http().post(`${API}/auth/login`).send({ identifier: email, password: PASSWORD }).expect(200);
      return { id: user._id.toString(), email, token: res.body.accessToken as string };
    },
    async close() {
      await connection.dropDatabase();
      await app.close();
    },
  };
}
