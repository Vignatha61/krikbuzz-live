import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { closeDatabase, initDatabase } from '../src/db/index.ts';
import { createApiApp } from '../src/server/app.ts';

const app = createApiApp();

describe('Auth input and security regression suite', () => {
  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    delete process.env.DATABASE_URL;
    await initDatabase({ pgliteDataDir: 'memory://', autoMigrate: true });
  });

  afterAll(async () => {
    await closeDatabase();
  });

  it('verifies API app responds correctly to auth endpoints', async () => {
    const res = await request(app).post('/api/auth/login').send({
      email: 'nonexistent@krikbuzz.test',
      password: 'SomePassword1!',
    });
    expect(res.status).toBe(401);
  });
});
