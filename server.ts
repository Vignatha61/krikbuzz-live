import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import dotenv from 'dotenv';
import express from 'express';
import { initDatabase, closeDatabase } from './src/db/index.ts';
import { DEMO_MATCH_ID } from './src/db/seedData.ts';
import { createApiApp } from './src/server/app.ts';
import {
  ensureDemoMatchSeeded,
  getMatchDetail,
  isDemoSimulatorEnabled,
  setEngineCallbacks,
  simulateNextBall,
} from './src/server/cricketEngine.ts';
import {
  getCricketSyncStatus,
  hydrateSyncStateFromDb,
  setCricketSyncCallbacks,
  syncMatchesFromProvider,
} from './src/server/cricketDataSync.ts';
import { cleanLegacyFictionalData } from './src/server/cleanLegacyData.ts';
import { MatchWebSocketHub } from './src/server/wsHub.ts';
import { sendWicketNotifications } from './src/server/pushService.ts';
import { diagnoseRedisEnvironment } from './src/server/redisAdapter.ts';

import { eq } from 'drizzle-orm';
import { getDb } from './src/db/index.ts';
import { users } from './src/db/schema.ts';
import { assertProductionAuthSecrets, hashPassword, verifyPassword } from './src/server/auth.ts';

dotenv.config();

function readCliArg(flag: string): string | undefined {
  const idx = process.argv.indexOf(flag);
  if (idx >= 0 && idx + 1 < process.argv.length) {
    return process.argv[idx + 1];
  }
  const inline = process.argv.find((arg) => arg.startsWith(`${flag}=`));
  return inline ? inline.slice(flag.length + 1) : undefined;
}

async function ensureEnvAdminUser(): Promise<void> {
  const email = process.env.ADMIN_EMAIL?.trim().toLowerCase() ?? '';
  const password = process.env.ADMIN_PASSWORD ?? '';
  const name = process.env.ADMIN_NAME?.trim() || 'Match Admin';
  if (!email || !email.includes('@') || password.length < 8) {
    return;
  }

  const db = getDb();
  const existing = await db
    .select({ id: users.id, passwordHash: users.passwordHash, role: users.role })
    .from(users)
    .where(eq(users.email, email))
    .limit(1);

  if (existing.length > 0) {
    const account = existing[0]!;
    const passwordValid = await verifyPassword(password, account.passwordHash);
    if (passwordValid && account.role === 'admin' && process.env.FORCE_ADMIN_SYNC !== 'true') {
      return; // Already synced and password unchanged — skip redundant reset
    }
    const passwordHash = await hashPassword(password);
    await db
      .update(users)
      .set({ name, passwordHash, role: 'admin' })
      .where(eq(users.email, email));
    console.log('[krikbuzz] Admin account synced from environment configuration.');
  } else {
    const passwordHash = await hashPassword(password);
    await db.insert(users).values({
      email,
      name,
      passwordHash,
      role: 'admin',
    });
    console.log('[krikbuzz] Admin account created from environment configuration.');
  }
}

async function bootstrap() {
  assertProductionAuthSecrets();
  const cliPort = readCliArg('--port');
  const cliHost = readCliArg('--host');
  const port = Number.parseInt(cliPort ?? process.env.PORT ?? '3000', 10) || 3000;
  const host = cliHost ?? process.env.HOST ?? '0.0.0.0';
  const simulateIntervalMs = Math.max(
    1000,
    Number.parseInt(process.env.SIMULATE_INTERVAL_MS ?? '2800', 10) || 2800,
  );
  const simulatorEnabled = isDemoSimulatorEnabled();
  const autoSimulate = simulatorEnabled && process.env.AUTO_SIMULATE !== 'false';
  const cricApiConfigured = Boolean(process.env.CRICAPI_KEY?.trim());
  const syncIntervalMs = Math.max(
    60_000,
    Number.parseInt(process.env.CRICAPI_POLL_INTERVAL_MS ?? '900000', 10) || 900_000,
  );

  const dbHandle = await initDatabase({ autoMigrate: true });
  console.log(
    `[krikbuzz] Simulator config: simulatorEnabled=${simulatorEnabled}, autoSimulate=${autoSimulate}, simulateIntervalMs=${simulateIntervalMs}, nodeEnv=${process.env.NODE_ENV ?? 'unset'}, enableDemoFlag=${process.env.ENABLE_DEMO_SIMULATOR ?? 'unset'}`,
  );
  if (simulatorEnabled) {
    await ensureDemoMatchSeeded();
  } else if (process.env.CLEAN_LEGACY_DATA === 'true') {
    const cleanup = await cleanLegacyFictionalData();
    if (cleanup.cleaned) {
      console.log(
        `[krikbuzz] Removed legacy fictional data from ${dbHandle.mode} DB (deletedMatches=${JSON.stringify(cleanup.deletedMatches)}, archivedMatches=${JSON.stringify(cleanup.archivedMatches)}, deletedPlayers=${cleanup.deletedPlayers}).`,
      );
    }
  } else {
    console.log(`[krikbuzz] Startup legacy cleanup skipped (non-destructive by default).`);
  }
  await ensureEnvAdminUser();
  const cachedMatchCount = await hydrateSyncStateFromDb();

  if (!cricApiConfigured) {
    console.log(
      `[krikbuzz] Database ready (${dbHandle.mode}). CRICAPI_KEY not configured — awaiting real match feed configuration (no fictional fixtures seeded).`,
    );
  } else {
    console.log(
      `[krikbuzz] Database ready (${dbHandle.mode}). Cached real CricketData matches: ${cachedMatchCount}.`,
    );
  }

  let hub: MatchWebSocketHub;
  const app = createApiApp({
    onChatMessage: (matchId, message) => {
      hub?.broadcastChat(matchId, message);
    },
  });
  // Respect X-Forwarded-* headers from reverse proxies (nginx / Cloud Run / AI Studio preview)
  app.set('trust proxy', 1);

  const server = http.createServer(app);
  // Keep Node keep-alive slightly longer than common 60s reverse-proxy idle timeouts to avoid 502 resets
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;
  server.on('error', (err) => {
    console.error('[krikbuzz] HTTP server error:', err);
  });

  const redisUrl = process.env.REDIS_URL?.trim();
  hub = new MatchWebSocketHub(server, '/ws', { redisUrl });
  if (redisUrl) {
    console.log('[krikbuzz] WebSocket hub configured with Redis Pub/Sub multi-instance scaling.');
  }

  void diagnoseRedisEnvironment(redisUrl)
    .then((diag) => {
      console.log(
        `[krikbuzz-redis] Diagnostics: urlPresent=${diag.urlPresent}, parsed=${diag.parsed}, protocol=${diag.protocol ?? 'none'}, protocolSupported=${diag.protocolSupported}, tlsEnabled=${diag.tlsEnabled}, tlsMatchesProvider=${diag.tlsMatchesProvider}, pubConnected=${diag.pubConnected}, subConnected=${diag.subConnected}, authSucceeded=${diag.authSucceeded}, pingSucceeded=${diag.pingSucceeded}, errorType=${diag.errorType}`,
      );
      try {
        const diagPath = path.resolve(process.cwd(), '.data', 'redis-diag.json');
        fs.mkdirSync(path.dirname(diagPath), { recursive: true });
        fs.writeFileSync(diagPath, JSON.stringify(diag, null, 2));
      } catch {
        // Non-fatal if diagnostic directory is read-only
      }
    })
    .catch(() => {});

  setEngineCallbacks({
    onBall: (ball, match) => {
      hub.broadcastBall(ball, match);
      if (ball.isWicket) {
        void sendWicketNotifications(ball, match);
      }
    },
    onBallCommentary: (matchId, seq, aiCommentary) =>
      hub.broadcastBallCommentary(matchId, seq, aiCommentary),
    onLeaderboardUpdate: (matchId, entries) => hub.broadcastLeaderboard(matchId, entries),
    onInningsSummary: (matchId, summary) => hub.broadcastInningsSummary(matchId, summary),
  });

  setCricketSyncCallbacks({
    onMatchUpdated: (matchId) => {
      void getMatchDetail(matchId)
        .then((detail) => {
          if (detail) {
            hub.broadcastMatchUpdate(detail);
          }
        })
        .catch(() => {});
    },
  });

  const distDir = path.resolve(process.cwd(), 'dist');
  const distIndexPath = path.join(distDir, 'index.html');
  const allowDist = process.env.SERVE_DIST !== 'false';

  if (allowDist && !fs.existsSync(distIndexPath)) {
    console.log('[krikbuzz] Production client bundle ./dist missing — building once to disable Vite HMR port 24678...');
    try {
      const { build: buildViteClient } = await import('vite');
      await buildViteClient({ logLevel: 'warn' });
      console.log('[krikbuzz] Built ./dist successfully.');
    } catch (err) {
      console.error('[krikbuzz] Failed to auto-build ./dist:', err);
    }
  }

  const shouldServeDist =
    process.env.NODE_ENV === 'production' || (allowDist && fs.existsSync(distIndexPath));

  if (!shouldServeDist) {
    // Prevent Vite 8 middlewareMode from injecting a client that connects to ws://<host>:24678
    app.get('/@vite/client', (_req, res) => {
      res.type('application/javascript').send(
        'export function createHotContext(){return {accept(){},dispose(){},prune(){},invalidate(){},on(){},off(){},send(){},data:{}}} export function injectQuery(url){return url} export function updateStyle(){} export function removeStyle(){} export function ErrorOverlay(){}\n',
      );
    });
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false, ws: false },
      appType: 'spa',
    });
    app.use(vite.middlewares);
    console.log('[krikbuzz] Serving client via Vite dev middleware (HMR client neutralized).');
  } else {
    app.use(
      '/assets',
      express.static(path.join(distDir, 'assets'), {
        immutable: true,
        maxAge: '1y',
      }),
    );
    app.use(
      express.static(distDir, {
        index: false,
      }),
    );
    app.get('*', (req, res) => {
      if (req.path.startsWith('/api/') || req.path.startsWith('/ws')) {
        res.status(404).json({ error: 'Not found' });
        return;
      }
      res.setHeader('Cache-Control', 'no-store');
      res.sendFile(distIndexPath);
    });
    console.log('[krikbuzz] Serving bundled production client from ./dist (no Vite HMR client).');
  }

  let simTimer: NodeJS.Timeout | null = null;
  let syncTimer: NodeJS.Timeout | null = null;
  let shuttingDown = false;
  const scheduleNextTick = (delayMs = simulateIntervalMs) => {
    if (!autoSimulate || shuttingDown) return;
    simTimer = setTimeout(() => {
      const tickStartedAt = Date.now();
      void simulateNextBall(DEMO_MATCH_ID)
        .catch((err) => {
          const pgErr = err as { code?: string; cause?: { code?: string }; message?: string };
          const code = pgErr?.code ?? pgErr?.cause?.code;
          const detail = code ? `code=${code}` : '';
          console.error(
            `[krikbuzz] Live tick error${detail ? ` (${detail})` : ''}:`,
            pgErr?.message ?? err,
          );
        })
        .finally(() => {
          const elapsedMs = Date.now() - tickStartedAt;
          const nextDelayMs = Math.max(250, simulateIntervalMs - elapsedMs);
          scheduleNextTick(nextDelayMs);
        });
    }, delayMs);
  };
  scheduleNextTick();

  const getAdaptivePollDelayMs = async (): Promise<number> => {
    if (process.env.CRICAPI_POLL_INTERVAL_MS?.trim()) {
      return syncIntervalMs;
    }
    try {
      const status = await getCricketSyncStatus();
      if (status.remainingToday <= 2) {
        return 30 * 60_000; // Quota exhausted/critical — back off without burning requests
      }
      if (status.counts.liveMatches > 0 && status.remainingToday > 15) {
        return 3 * 60_000; // Live matches get faster 3-minute updates when budget permits
      }
    } catch {
      // Fallback to default interval
    }
    return syncIntervalMs;
  };

  const scheduleRealSync = async () => {
    if (!cricApiConfigured || shuttingDown) return;
    const delayMs = await getAdaptivePollDelayMs();
    if (shuttingDown) return;
    syncTimer = setTimeout(() => {
      void syncMatchesFromProvider({ includeSchedule: false })
        .catch((err) => {
          console.warn('[krikbuzz] Scheduled CricketData sync error:', err instanceof Error ? err.message : err);
        })
        .finally(() => {
          void scheduleRealSync();
        });
    }, delayMs);
  };
  void scheduleRealSync();

  await new Promise<void>((resolve) => {
    server.listen(port, host, () => resolve());
  });
  console.log(`[krikbuzz] Server listening on http://${host}:${port} (WS: /ws)`);

  if (cricApiConfigured) {
    void syncMatchesFromProvider({ includeSchedule: cachedMatchCount === 0 })
      .then((syncResult) => {
        console.log(
          `[krikbuzz] CricketData startup sync: ${syncResult.synced} matches synced${syncResult.reason ? ` (${syncResult.reason})` : ''}.`,
        );
      })
      .catch((err) => {
        console.warn('[krikbuzz] Startup CricketData sync error:', err instanceof Error ? err.message : err);
      });
  }

  const shutdown = async () => {
    shuttingDown = true;
    if (simTimer) clearTimeout(simTimer);
    if (syncTimer) clearTimeout(syncTimer);
    await hub.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await closeDatabase();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}

process.on('unhandledRejection', (reason) => {
  const msg = reason instanceof Error ? reason.message : String(reason);
  console.error('[krikbuzz] Unhandled promise rejection:', msg);
});

process.on('uncaughtException', (err) => {
  console.error('[krikbuzz] Uncaught exception:', err.message);
});

bootstrap().catch((err) => {
  console.error('[krikbuzz] Failed to start server:', err);
  process.exit(1);
});
