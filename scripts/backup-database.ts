import fs from 'node:fs';
import path from 'node:path';
import { initDatabase, closeDatabase, getDb } from '../src/db/index.ts';
import {
  users,
  matches,
  players,
  matchPlayerStats,
  balls,
  inningsSummaries,
  predictions,
  leaderboardEntries,
  chatMessages,
  authOtps,
  passwordResetTokens,
} from '../src/db/schema.ts';

export async function createDatabaseBackup(): Promise<string> {
  await initDatabase();
  const db = getDb();

  console.log('[backup] Starting full database backup...');

  const [
    usersData,
    matchesData,
    playersData,
    statsData,
    ballsData,
    summariesData,
    predsData,
    leaderboardData,
    chatsData,
    otpsData,
    resetTokensData,
  ] = await Promise.all([
    db.select().from(users),
    db.select().from(matches),
    db.select().from(players),
    db.select().from(matchPlayerStats),
    db.select().from(balls),
    db.select().from(inningsSummaries),
    db.select().from(predictions),
    db.select().from(leaderboardEntries),
    db.select().from(chatMessages),
    db.select().from(authOtps),
    db.select().from(passwordResetTokens),
  ]);

  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backup = {
    metadata: {
      timestamp: new Date().toISOString(),
      version: '1.0',
      app: 'Krikbuzz Live',
      counts: {
        users: usersData.length,
        matches: matchesData.length,
        players: playersData.length,
        matchPlayerStats: statsData.length,
        balls: ballsData.length,
        inningsSummaries: summariesData.length,
        predictions: predsData.length,
        leaderboardEntries: leaderboardData.length,
        chatMessages: chatsData.length,
        authOtps: otpsData.length,
        passwordResetTokens: resetTokensData.length,
      },
    },
    tables: {
      users: usersData,
      matches: matchesData,
      players: playersData,
      matchPlayerStats: statsData,
      balls: ballsData,
      inningsSummaries: summariesData,
      predictions: predsData,
      leaderboardEntries: leaderboardData,
      chatMessages: chatsData,
      authOtps: otpsData,
      passwordResetTokens: resetTokensData,
    },
  };

  const backupDir = path.resolve(process.cwd(), 'backups');
  if (!fs.existsSync(backupDir)) {
    fs.mkdirSync(backupDir, { recursive: true });
  }

  const backupFile = path.join(backupDir, `backup-${timestamp}.json`);
  const latestFile = path.join(backupDir, 'backup-latest.json');

  const json = JSON.stringify(backup, null, 2);
  fs.writeFileSync(backupFile, json, 'utf8');
  fs.writeFileSync(latestFile, json, 'utf8');

  console.log(`[backup] Successfully wrote backup to ${backupFile}`);
  console.log(`[backup] Summary:`, backup.metadata.counts);

  return backupFile;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  createDatabaseBackup()
    .then(async (file) => {
      console.log(`[backup] Completed backup at ${file}`);
      await closeDatabase();
      process.exit(0);
    })
    .catch(async (err) => {
      console.error('[backup] Failed to create backup:', err);
      await closeDatabase();
      process.exit(1);
    });
}
