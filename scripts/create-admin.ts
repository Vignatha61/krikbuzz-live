import dotenv from 'dotenv';
import { eq } from 'drizzle-orm';
import { initDatabase, closeDatabase, getDb } from '../src/db/index.ts';
import { users } from '../src/db/schema.ts';
import { hashPassword } from '../src/server/auth.ts';

dotenv.config();

function readArg(flag: string): string | undefined {
  const idx = process.argv.indexOf(flag);
  if (idx >= 0 && idx + 1 < process.argv.length) {
    return process.argv[idx + 1];
  }
  return undefined;
}

async function main() {
  const email = (readArg('--email') ?? process.env.ADMIN_EMAIL ?? '').trim().toLowerCase();
  const password = readArg('--password') ?? process.env.ADMIN_PASSWORD ?? '';
  const name = (readArg('--name') ?? process.env.ADMIN_NAME ?? 'Match Admin').trim();

  if (!email || !email.includes('@')) {
    console.error('Provide a valid email via ADMIN_EMAIL or --email <email>.');
    process.exit(1);
  }
  if (password.length < 8) {
    console.error('Provide a password (min 8 chars) via ADMIN_PASSWORD or --password <password>.');
    process.exit(1);
  }

  if (!process.env.DATABASE_URL?.trim()) {
    console.warn(
      'Notice: DATABASE_URL is not set. Writing to embedded PostgreSQL (.data/krikbuzz-pg). Stop the running server first to avoid single-writer contention, or set ADMIN_EMAIL/ADMIN_PASSWORD in .env for in-process bootstrap.',
    );
  }

  await initDatabase({ autoMigrate: true });
  const db = getDb();
  const passwordHash = await hashPassword(password);

  const existing = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.email, email))
    .limit(1);

  if (existing.length > 0) {
    await db
      .update(users)
      .set({ name, passwordHash, role: 'admin' })
      .where(eq(users.email, email));
    console.log(`Updated existing account "${email}" to admin role.`);
  } else {
    await db.insert(users).values({
      email,
      name,
      passwordHash,
      role: 'admin',
    });
    console.log(`Created admin account "${email}".`);
  }

  await closeDatabase();
}

main().catch((err) => {
  console.error('Admin creation failed:', err);
  process.exit(1);
});
