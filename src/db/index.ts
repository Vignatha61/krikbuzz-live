import fs from 'node:fs';
import path from 'node:path';
import { drizzle as drizzlePg, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { drizzle as drizzlePglite } from 'drizzle-orm/pglite';
import { PGlite } from '@electric-sql/pglite';
import pg from 'pg';
import * as schema from './schema.ts';

const { Pool } = pg;

export type AppDatabase = NodePgDatabase<typeof schema>;
export type DatabaseMode = 'postgres' | 'pglite';

interface DbHandle {
  db: AppDatabase;
  mode: DatabaseMode;
  pool: pg.Pool | null;
  pglite: PGlite | null;
  execRaw: (sqlText: string) => Promise<void>;
}

let handle: DbHandle | null = null;
let initPromise: Promise<DbHandle> | null = null;

function shouldUseSsl(connectionString: string): boolean | { rejectUnauthorized: boolean } {
  const explicit = process.env.DATABASE_SSL?.toLowerCase();
  if (explicit === 'false' || explicit === '0') return false;
  if (explicit === 'true' || explicit === '1') return { rejectUnauthorized: true };
  if (connectionString.includes('sslmode=disable')) return false;
  if (connectionString.includes('sslmode=require') || connectionString.includes('neon.tech')) {
    return { rejectUnauthorized: true };
  }
  try {
    const parsed = new URL(connectionString);
    const host = parsed.hostname;
    if (host === 'localhost' || host === '127.0.0.1' || host === 'postgres' || host === '::1') {
      return false;
    }
    return { rejectUnauthorized: true };
  } catch {
    return false;
  }
}

export async function applySqlMigrations(execRaw: (sqlText: string) => Promise<void>): Promise<void> {
  const drizzleDir = path.resolve(process.cwd(), 'drizzle');
  if (!fs.existsSync(drizzleDir)) {
    throw new Error('Migrations directory ./drizzle not found. Run npm run db:generate first.');
  }

  await execRaw(`
    CREATE TABLE IF NOT EXISTS "__krikbuzz_migrations" (
      "filename" text PRIMARY KEY,
      "applied_at" timestamptz NOT NULL DEFAULT now()
    );
  `);

  const files = fs
    .readdirSync(drizzleDir)
    .filter((file) => file.endsWith('.sql'))
    .sort();

  for (const filename of files) {
    const fullPath = path.join(drizzleDir, filename);
    const rawSql = fs.readFileSync(fullPath, 'utf8');
    const statements = rawSql
      .split('--> statement-breakpoint')
      .map((s) => s.trim())
      .filter((s) => s.length > 0);

    // Execute each statement idempotently when running directly against fresh/existing DBs
    const alreadyCheck = await execCheckMigration(filename);
    if (alreadyCheck) continue;

    for (const stmt of statements) {
      try {
        await execRaw(stmt);
      } catch (err) {
        const pgErr = err as { code?: string; message?: string; cause?: { code?: string } };
        const code = pgErr.code || pgErr.cause?.code;
        // Tolerate already-exists errors on re-run
        if (code === '42P07' || code === '42710' || code === '42723' || code === '42701') {
          continue;
        }
        throw err;
      }
    }

    await recordMigration(filename);
  }
}

async function execCheckMigration(filename: string): Promise<boolean> {
  if (!handle) return false;
  if (handle.pool) {
    const result = await handle.pool.query(
      'SELECT 1 FROM "__krikbuzz_migrations" WHERE filename = $1 LIMIT 1',
      [filename],
    );
    return (result.rowCount ?? 0) > 0;
  }
  if (handle.pglite) {
    const result = await handle.pglite.query(
      'SELECT 1 FROM "__krikbuzz_migrations" WHERE filename = $1 LIMIT 1',
      [filename],
    );
    return result.rows.length > 0;
  }
  return false;
}

async function recordMigration(filename: string): Promise<void> {
  if (!handle) return;
  if (handle.pool) {
    await handle.pool.query(
      'INSERT INTO "__krikbuzz_migrations" (filename) VALUES ($1) ON CONFLICT (filename) DO NOTHING',
      [filename],
    );
    return;
  }
  if (handle.pglite) {
    await handle.pglite.query(
      'INSERT INTO "__krikbuzz_migrations" (filename) VALUES ($1) ON CONFLICT (filename) DO NOTHING',
      [filename],
    );
  }
}

export async function initDatabase(options?: {
  databaseUrl?: string;
  pgliteDataDir?: string;
  autoMigrate?: boolean;
}): Promise<DbHandle> {
  if (handle) return handle;
  if (initPromise) return initPromise;

  initPromise = (async () => {
    const dbUrl = options?.databaseUrl ?? process.env.DATABASE_URL?.trim() ?? '';

    if (process.env.NODE_ENV === 'test' || process.env.VITEST === 'true') {
      if (dbUrl && dbUrl !== 'memory://') {
        try {
          const parsed = new URL(dbUrl);
          const host = (parsed.hostname || '').toLowerCase();
          const isAllowedLocal =
            host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '';
          if (!isAllowedLocal) {
            throw new Error(
              `SECURITY BLOCKER: Test database initialization attempted against remote/production hostname "${host}".`,
            );
          }
        } catch (err) {
          if (err instanceof Error && err.message.includes('SECURITY BLOCKER')) throw err;
          throw new Error('SECURITY BLOCKER: Malformed or ambiguous database URL in test environment.');
        }
      }
    }

    if (dbUrl.length > 0) {
      const pool = new Pool({
        connectionString: dbUrl,
        ssl: shouldUseSsl(dbUrl),
        max: 10,
        connectionTimeoutMillis: 10_000,
        idleTimeoutMillis: 25_000,
        keepAlive: true,
        keepAliveInitialDelayMillis: 10_000,
        query_timeout: 12_000,
        statement_timeout: 12_000,
      });

      pool.on('error', (err) => {
        console.error('[krikbuzz] PostgreSQL pool idle client error:', err.message);
      });

      const db = drizzlePg(pool, { schema });
      const created: DbHandle = {
        db,
        mode: 'postgres',
        pool,
        pglite: null,
        execRaw: async (sqlText: string) => {
          await pool.query(sqlText);
        },
      };
      handle = created;
      if (options?.autoMigrate !== false) {
        await applySqlMigrations(created.execRaw);
      }
      return created;
    }

    const dataDir =
      options?.pgliteDataDir ??
      process.env.PGLITE_DATA_DIR ??
      (process.env.NODE_ENV === 'test'
        ? 'memory://'
        : path.resolve(process.cwd(), '.data', 'krikbuzz-pg'));

    if (dataDir !== 'memory://') {
      fs.mkdirSync(path.dirname(dataDir), { recursive: true });
    }

    const pglite = dataDir === 'memory://' ? new PGlite() : new PGlite(dataDir);
    await pglite.waitReady;

    const db = drizzlePglite(pglite, { schema }) as unknown as AppDatabase;
    const created: DbHandle = {
      db,
      mode: 'pglite',
      pool: null,
      pglite,
      execRaw: async (sqlText: string) => {
        await pglite.exec(sqlText);
      },
    };
    handle = created;
    if (options?.autoMigrate !== false) {
      await applySqlMigrations(created.execRaw);
    }
    return created;
  })();

  try {
    return await initPromise;
  } catch (err) {
    initPromise = null;
    handle = null;
    throw err;
  }
}

export function getDb(): AppDatabase {
  if (!handle) {
    throw new Error('Database not initialized. Call initDatabase() first.');
  }
  return handle.db;
}

export function getDatabaseMode(): DatabaseMode {
  return handle?.mode ?? (process.env.DATABASE_URL?.trim() ? 'postgres' : 'pglite');
}

export async function closeDatabase(): Promise<void> {
  const current = handle;
  handle = null;
  initPromise = null;
  if (!current) return;
  if (current.pool) {
    await current.pool.end();
  }
  if (current.pglite) {
    await current.pglite.close();
  }
}
