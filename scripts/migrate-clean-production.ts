import dotenv from 'dotenv';
import { closeDatabase, initDatabase } from '../src/db/index.ts';
import { cleanLegacyFictionalData, type CleanupSummary } from '../src/server/cleanLegacyData.ts';
import { syncMatchesFromProvider } from '../src/server/cricketDataSync.ts';

dotenv.config();

export interface ProductionMigrationResult extends CleanupSummary {
  syncedRealMatches: number;
  syncNote?: string;
}

export async function cleanFictionalProductionData(options?: {
  syncProvider?: boolean;
}): Promise<ProductionMigrationResult> {
  await initDatabase({ autoMigrate: true });
  const summary = await cleanLegacyFictionalData();

  let syncedRealMatches = 0;
  let syncNote: string | undefined;
  if (options?.syncProvider !== false && process.env.CRICAPI_KEY?.trim()) {
    const syncRes = await syncMatchesFromProvider({ force: true, includeSchedule: true });
    syncedRealMatches = syncRes.synced;
    syncNote = syncRes.reason;
  } else if (!process.env.CRICAPI_KEY?.trim()) {
    syncNote = 'CRICAPI_KEY not configured; no real provider matches synced.';
  }

  // Re-read counts after optional sync
  const refreshed = await cleanLegacyFictionalData();

  return {
    ...summary,
    counts: refreshed.counts,
    syncedRealMatches,
    syncNote,
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  cleanFictionalProductionData()
    .then(async (summary) => {
      console.log('[migrate-clean-production] Completed:', JSON.stringify(summary, null, 2));
      await closeDatabase();
      process.exit(0);
    })
    .catch(async (err) => {
      console.error('[migrate-clean-production] Failed:', err);
      await closeDatabase();
      process.exit(1);
    });
}
