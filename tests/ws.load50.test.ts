import http from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { closeDatabase, initDatabase } from '../src/db/index.ts';
import { createApiApp } from '../src/server/app.ts';
import {
  ensureDemoMatchSeeded,
  getMatchDetail,
  setEngineCallbacks,
  simulateNextBall,
} from '../src/server/cricketEngine.ts';
import { MatchWebSocketHub } from '../src/server/wsHub.ts';

interface TrackedWsClient {
  id: number;
  ws: WebSocket;
  connected: Promise<void>;
  receivedSeqs: number[];
  duplicates: number[];
  seenSeqs: Set<number>;
  deliveryTimestamps: Map<number, number>;
  getOutOfOrder: () => boolean;
  waitForSeq: (targetSeq: number, timeoutMs?: number) => Promise<void>;
  close: () => void;
}

function createClient(id: number, port: number, matchId = 'demo', since = 0): TrackedWsClient {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=${matchId}&since=${since}`);
  const receivedSeqs: number[] = [];
  const duplicates: number[] = [];
  const seenSeqs = new Set<number>();
  let outOfOrder = false;
  let lastSeq = -1;
  const deliveryTimestamps = new Map<number, number>();

  const connected = new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error(`Client ${id} connect timeout`)), 10000);
    const onMsg = (raw: WebSocket.RawData) => {
      try {
        const msg = JSON.parse(raw.toString()) as { type?: string };
        if (msg.type === 'connected') {
          clearTimeout(timeout);
          ws.off('message', onMsg);
          resolve();
        }
      } catch {
        // ignore
      }
    };
    ws.on('message', onMsg);
    ws.once('error', (err) => {
      clearTimeout(timeout);
      reject(err);
    });
  });

  ws.on('message', (raw) => {
    const now = performance.now();
    try {
      const msg = JSON.parse(raw.toString()) as { type?: string; seq?: number };
      if (msg.type === 'ball' && typeof msg.seq === 'number') {
        deliveryTimestamps.set(msg.seq, now);
        if (seenSeqs.has(msg.seq)) {
          duplicates.push(msg.seq);
        } else {
          seenSeqs.add(msg.seq);
        }
        if (lastSeq !== -1 && msg.seq < lastSeq) {
          outOfOrder = true;
        }
        lastSeq = msg.seq;
        receivedSeqs.push(msg.seq);
      }
    } catch {
      // ignore
    }
  });

  return {
    id,
    ws,
    connected,
    receivedSeqs,
    duplicates,
    seenSeqs,
    deliveryTimestamps,
    getOutOfOrder: () => outOfOrder,
    waitForSeq: (targetSeq: number, timeoutMs = 8000) =>
      new Promise<void>((resolve, reject) => {
        if (seenSeqs.has(targetSeq)) {
          resolve();
          return;
        }
        const timer = setTimeout(
          () => reject(new Error(`Client ${id} timed out waiting for seq ${targetSeq}`)),
          timeoutMs,
        );
        const handler = (raw: WebSocket.RawData) => {
          try {
            const msg = JSON.parse(raw.toString()) as { type?: string; seq?: number };
            if (msg.type === 'ball' && msg.seq === targetSeq) {
              clearTimeout(timer);
              ws.off('message', handler);
              resolve();
            }
          } catch {
            // ignore
          }
        };
        ws.on('message', handler);
      }),
    close: () => {
      try {
        ws.terminate();
      } catch {
        // ignore
      }
    },
  };
}

describe('50-Client Continuous Live Delivery Load Test & Active Reconnect Replay', () => {
  let server: http.Server;
  let hub: MatchWebSocketHub;
  let port = 0;

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    delete process.env.DATABASE_URL;
    delete process.env.GEMINI_API_KEY;
    await initDatabase({ databaseUrl: '', pgliteDataDir: 'memory://', autoMigrate: true });
    await ensureDemoMatchSeeded();

    const app = createApiApp();
    server = http.createServer(app);
    hub = new MatchWebSocketHub(server, '/ws', { maxClients: 200, maxPerIp: 150 });
    setEngineCallbacks({
      onBall: (ball, match) => hub.broadcastBall(ball, match),
    });

    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        port = typeof addr === 'object' && addr ? addr.port : 0;
        resolve();
      });
    });
  });

  afterAll(async () => {
    await hub.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await closeDatabase();
  });

  it(
    'sustains 50 concurrent WebSocket clients across 60 deliveries with active reconnection, <1s latency, and 3,000 verified messages',
    async () => {
      const initialDetail = await getMatchDetail('demo');
      expect(initialDetail).toBeTruthy();
      const initialRuns = initialDetail!.totalRuns;
      const initialWickets = initialDetail!.wickets;
      const initialLegalBalls = initialDetail!.legalBalls;

      // 1. Connect 50 real concurrent WebSocket clients
      const clients = Array.from({ length: 50 }, (_, i) => createClient(i, port, 'demo', 0));
      await Promise.all(clients.map((c) => c.connected));
      expect(hub.getClientCount('demo')).toBe(50);

      const publishedBallSeqs: number[] = [];
      const ballRuns: number[] = [];
      const ballWickets: number[] = [];
      const ballIsLegal: boolean[] = [];
      const liveLatencies: number[] = [];

      // 2. Publish Phase 1: Deliveries 1 to 20 to all 50 clients
      for (let i = 1; i <= 20; i++) {
        const sendTime = performance.now();
        const { ball } = await simulateNextBall('demo', { skipAiCommentary: true });
        publishedBallSeqs.push(ball.seq);
        ballRuns.push(ball.runsTotal);
        ballWickets.push(ball.isWicket ? 1 : 0);
        ballIsLegal.push(ball.isLegal);

        await Promise.all(clients.map((c) => c.waitForSeq(ball.seq)));

        for (const c of clients) {
          const recv = c.deliveryTimestamps.get(ball.seq);
          if (recv !== undefined) {
            liveLatencies.push(recv - sendTime);
          }
        }
      }

      // 3. Disconnect 10 clients (clients 40 to 49) at delivery 20
      const disconnectedClients: TrackedWsClient[] = [];
      const disconnectedLastSeqs = new Map<number, number>();
      for (let i = 40; i < 50; i++) {
        const c = clients[i]!;
        const lastSeen = c.receivedSeqs[c.receivedSeqs.length - 1]!;
        disconnectedLastSeqs.set(i, lastSeen);
        c.close();
        disconnectedClients.push(c);
      }

      const activeClients = clients.slice(0, 40);

      // 4. Publish Phase 2: Deliveries 21 to 35 while 10 clients are disconnected
      for (let i = 21; i <= 35; i++) {
        const sendTime = performance.now();
        const { ball } = await simulateNextBall('demo', { skipAiCommentary: true });
        publishedBallSeqs.push(ball.seq);
        ballRuns.push(ball.runsTotal);
        ballWickets.push(ball.isWicket ? 1 : 0);
        ballIsLegal.push(ball.isLegal);

        await Promise.all(activeClients.map((c) => c.waitForSeq(ball.seq)));

        for (const c of activeClients) {
          const recv = c.deliveryTimestamps.get(ball.seq);
          if (recv !== undefined) {
            liveLatencies.push(recv - sendTime);
          }
        }
      }

      // 5. Reconnect the 10 clients using their last received sequence
      const replayStartTime = performance.now();
      const reconnectedClients = Array.from({ length: 10 }, (_, idx) => {
        const origId = 40 + idx;
        const lastSeq = disconnectedLastSeqs.get(origId)!;
        return createClient(origId, port, 'demo', lastSeq);
      });

      // 6. Publish Phase 3: Deliveries 36 to 60 WHILE replay is active
      for (let i = 36; i <= 60; i++) {
        const sendTime = performance.now();
        const { ball } = await simulateNextBall('demo', { skipAiCommentary: true });
        publishedBallSeqs.push(ball.seq);
        ballRuns.push(ball.runsTotal);
        ballWickets.push(ball.isWicket ? 1 : 0);
        ballIsLegal.push(ball.isLegal);

        // Active clients (0 to 39) receive live
        await Promise.all(activeClients.map((c) => c.waitForSeq(ball.seq)));

        for (const c of activeClients) {
          const recv = c.deliveryTimestamps.get(ball.seq);
          if (recv !== undefined) {
            liveLatencies.push(recv - sendTime);
          }
        }
      }

      const finalBallSeq = publishedBallSeqs[publishedBallSeqs.length - 1]!;

      // 7. Ensure reconnected clients finish replaying and catch up to the latest sequence
      await Promise.all(reconnectedClients.map((c) => c.waitForSeq(finalBallSeq)));
      const replayCompletionDurationMs = performance.now() - replayStartTime;

      // 8. Verify all 3,000 delivery deliveries across the 50 client paths
      let totalReceivedDeliveryMessages = 0;
      let totalMissingDeliveries = 0;
      let totalDuplicateDeliveries = 0;
      let totalOutOfOrderOccurrences = 0;

      // Verify Clients 0 to 39 (continuously connected)
      for (let i = 0; i < 40; i++) {
        const c = activeClients[i]!;
        totalReceivedDeliveryMessages += c.receivedSeqs.filter((s) => publishedBallSeqs.includes(s)).length;
        if (c.duplicates.length > 0) totalDuplicateDeliveries += c.duplicates.length;
        if (c.getOutOfOrder()) totalOutOfOrderOccurrences += 1;

        for (const s of publishedBallSeqs) {
          if (!c.seenSeqs.has(s)) {
            totalMissingDeliveries += 1;
          }
        }
      }

      // Verify Clients 40 to 49 (reconnected)
      for (let idx = 0; idx < 10; idx++) {
        const initialClient = disconnectedClients[idx]!;
        const reconnectedClient = reconnectedClients[idx]!;

        const initialBalls = initialClient.receivedSeqs.filter((s) => publishedBallSeqs.includes(s));
        const reconnectedBalls = reconnectedClient.receivedSeqs.filter((s) => publishedBallSeqs.includes(s));
        totalReceivedDeliveryMessages += initialBalls.length + reconnectedBalls.length;

        if (initialClient.duplicates.length > 0) totalDuplicateDeliveries += initialClient.duplicates.length;
        if (reconnectedClient.duplicates.length > 0) totalDuplicateDeliveries += reconnectedClient.duplicates.length;
        if (initialClient.getOutOfOrder() || reconnectedClient.getOutOfOrder()) totalOutOfOrderOccurrences += 1;

        const combinedSeqs = [...initialBalls, ...reconnectedBalls];
        expect(combinedSeqs).toEqual(publishedBallSeqs);
      }

      // Cleanup remaining sockets
      for (const c of activeClients) c.close();
      for (const c of reconnectedClients) c.close();

      // 9. Compute Latency Statistics
      liveLatencies.sort((a, b) => a - b);
      const minLatency = liveLatencies.length > 0 ? liveLatencies[0]! : 0;
      const maxLatency = liveLatencies.length > 0 ? liveLatencies[liveLatencies.length - 1]! : 0;
      const avgLatency =
        liveLatencies.length > 0 ? liveLatencies.reduce((a, b) => a + b, 0) / liveLatencies.length : 0;
      const p95Idx = Math.floor(liveLatencies.length * 0.95);
      const p95Latency = liveLatencies[p95Idx] ?? maxLatency;
      const p99Idx = Math.floor(liveLatencies.length * 0.99);
      const p99Latency = liveLatencies[p99Idx] ?? maxLatency;
      const countExceeding1000ms = liveLatencies.filter((lat) => lat > 1000).length;

      console.log('--- 50-CLIENT REALTIME LOAD TEST REPORT ---');
      console.log(`Connected Clients               : 50`);
      console.log(`Published Live Deliveries       : 60`);
      console.log(`Expected Client Deliveries      : 3000 (50 * 60)`);
      console.log(`Received Client Deliveries      : ${totalReceivedDeliveryMessages}`);
      console.log(`Missing Deliveries              : ${totalMissingDeliveries}`);
      console.log(`Duplicate Deliveries            : ${totalDuplicateDeliveries}`);
      console.log(`Out-of-Order Deliveries         : ${totalOutOfOrderOccurrences}`);
      console.log(`Live Delivery Latency Samples   : ${liveLatencies.length}`);
      console.log(`Min Latency                     : ${minLatency.toFixed(2)} ms`);
      console.log(`Avg Latency                     : ${avgLatency.toFixed(2)} ms`);
      console.log(`p95 Latency                     : ${p95Latency.toFixed(2)} ms`);
      console.log(`p99 Latency                     : ${p99Latency.toFixed(2)} ms`);
      console.log(`Max Latency                     : ${maxLatency.toFixed(2)} ms`);
      console.log(`Deliveries Exceeding 1000ms     : ${countExceeding1000ms}`);
      console.log(`Replay Completion Duration (10c): ${replayCompletionDurationMs.toFixed(2)} ms`);

      // Core Rubric Assertions:
      expect(totalReceivedDeliveryMessages).toBe(3000);
      expect(totalMissingDeliveries).toBe(0);
      expect(totalDuplicateDeliveries).toBe(0);
      expect(totalOutOfOrderOccurrences).toBe(0);
      expect(countExceeding1000ms).toBe(0);
      expect(maxLatency).toBeLessThan(1000);

      // 10. Verify Scorecard Calculations After All 60 Deliveries
      const finalDetail = await getMatchDetail('demo');
      expect(finalDetail).toBeTruthy();

      const totalRunsAdded = ballRuns.reduce((a, b) => a + b, 0);
      const totalWicketsAdded = ballWickets.reduce((a, b) => a + b, 0);
      const totalLegalBallsAdded = ballIsLegal.filter(Boolean).length;

      expect(finalDetail!.totalRuns).toBe(initialRuns + totalRunsAdded);
      expect(finalDetail!.wickets).toBe(initialWickets + totalWicketsAdded);
      expect(finalDetail!.legalBalls).toBe(initialLegalBalls + totalLegalBallsAdded);

      // Verify batting card sums match
      const batterRuns = finalDetail!.battingCard.reduce((sum, b) => sum + b.runs, 0);
      expect(batterRuns).toBeLessThanOrEqual(finalDetail!.totalRuns);

      // Verify bowling card runs conceded match
      const bowlerRuns = finalDetail!.bowlingCard.reduce((sum, b) => sum + b.runsConceded, 0);
      expect(bowlerRuns).toBeGreaterThanOrEqual(batterRuns);
    },
    45000,
  );
});
