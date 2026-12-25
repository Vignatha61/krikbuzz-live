import dotenv from 'dotenv';
import { initDatabase, closeDatabase } from './index.ts';

dotenv.config();

async function main() {
  const dbUrl = process.env.DATABASE_URL?.trim();
  if (!dbUrl) {
    console.log('DATABASE_URL is not set; migrating embedded local PostgreSQL (.data/krikbuzz-pg).');
  }
  const handle = await initDatabase({ autoMigrate: true });
  console.log(`Migrations applied successfully using ${handle.mode} backend.`);
  await closeDatabase();
}

main().catch((err) => {
  console.error('Migration failed:', err);
  process.exit(1);
});
