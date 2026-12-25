import http from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { closeDatabase, initDatabase } from '../src/db/index.ts';
import { createApiApp } from '../src/server/app.ts';
import {
  ensureDemoMatchSeeded,
  setEngineCallbacks,
  simulateNextBall,
} from '../src/server/cricketEngine.ts';
import { MatchWebSocketHub } from '../src/server/wsHub.ts';

function connectClient(url: string) {
  const receivedSeqs: number[] = [];
  const duplicates: number[] = [];
  const seen = new Set<number>();
  let outOfOrder = false;

  const ws = new WebSocket(url);

  const connected = new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('WS connected timeout')), 5000);
    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString()) as { type: string; seq?: number };
      if (msg.type === 'ball' && typeof msg.seq === 'number') {
        if (seen.has(msg.seq)) duplicates.push(msg.seq);
        seen.add(msg.seq);
        const last = receivedSeqs[receivedSeqs.length - 1];
        if (last !== undefined && msg.seq < last) outOfOrder = true;
        receivedSeqs.push(msg.seq);
      } else if (msg.type === 'connected') {
        clearTimeout(timeout);
        resolve();
      }
    });
    ws.on('error', (err) => {
      clearTimeout(timeout);
      reject(err);
    });
  });

  return {
    ws,
    connected,
    receivedSeqs,
    duplicates,
    getOutOfOrder: () => outOfOrder,
    waitForSeq: (targetSeq: number) =>
      new Promise<void>((resolve, reject) => {
        if (seen.has(targetSeq)) {
          resolve();
          return;
        }
        const timer = setTimeout(() => reject(new Error(`Timed out waiting for seq ${targetSeq}`)), 5000);
        const handler = (raw: WebSocket.RawData) => {
          const msg = JSON.parse(raw.toString()) as { type: string; seq?: number };
          if (msg.type === 'ball' && msg.seq === targetSeq) {
            clearTimeout(timer);
            ws.off('message', handler);
            resolve();
          }
        };
        ws.on('message', handler);
      }),
  };
}

describe('WebSocket replay, reconnect, and 50-client concurrency', () => {
  let server: http.Server;
  let hub: MatchWebSocketHub;
  let port = 0;

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    delete process.env.DATABASE_URL;
    delete process.env.GEMINI_API_KEY;
    await initDatabase({ pgliteDataDir: 'memory://', autoMigrate: true });
    await ensureDemoMatchSeeded();

    const app = createApiApp();
    server = http.createServer(app);
    hub = new MatchWebSocketHub(server, '/ws');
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

  it('replays missed balls in order without duplicates on reconnect', async () => {
    const first = connectClient(`ws://127.0.0.1:${port}/ws?matchId=demo&since=0`);
    await first.connected;
    expect(first.receivedSeqs.length).toBeGreaterThanOrEqual(6);
    expect(first.duplicates).toEqual([]);
    expect(first.getOutOfOrder()).toBe(false);

    const lastSeen = first.receivedSeqs[first.receivedSeqs.length - 1]!;
    first.ws.close();

    // Simulate 3 balls while disconnected
    const b1 = await simulateNextBall('demo', { skipAiCommentary: true });
    const b2 = await simulateNextBall('demo', { skipAiCommentary: true });
    const b3 = await simulateNextBall('demo', { skipAiCommentary: true });

    const reconnected = connectClient(
      `ws://127.0.0.1:${port}/ws?matchId=demo&since=${lastSeen}`,
    );
    await reconnected.connected;

    expect(reconnected.receivedSeqs).toEqual([b1.ball.seq, b2.ball.seq, b3.ball.seq]);
    expect(reconnected.duplicates).toEqual([]);
    expect(reconnected.getOutOfOrder()).toBe(false);
    reconnected.ws.close();
  });

  it('broadcasts live deliveries to 50 concurrent WebSocket clients within 1 second', async () => {
    const clients = Array.from({ length: 50 }, () =>
      connectClient(`ws://127.0.0.1:${port}/ws?matchId=demo&since=0`),
    );

    await Promise.all(clients.map((c) => c.connected));
    expect(hub.getClientCount('demo')).toBe(50);

    const start = Date.now();
    const { ball } = await simulateNextBall('demo', { skipAiCommentary: true });
    await Promise.all(clients.map((c) => c.waitForSeq(ball.seq)));
    const elapsedMs = Date.now() - start;

    expect(elapsedMs).toBeLessThan(1000);
    for (const c of clients) {
      expect(c.duplicates).toEqual([]);
      expect(c.getOutOfOrder()).toBe(false);
      c.ws.close();
    }
  });

  it('replays large gaps (>120 missed deliveries, e.g. 250 balls) in ascending order without truncation or duplicates', async () => {
    const simulatedSeqs: number[] = [];
    for (let i = 0; i < 250; i++) {
      const res = await simulateNextBall('demo', { skipAiCommentary: true });
      simulatedSeqs.push(res.ball.seq);
    }
    const firstSeq = simulatedSeqs[0]! - 1;

    const client = connectClient(`ws://127.0.0.1:${port}/ws?matchId=demo&since=${firstSeq}`);
    await client.connected;

    await client.waitForSeq(simulatedSeqs[simulatedSeqs.length - 1]!);

    expect(client.receivedSeqs.length).toBe(250);
    expect(client.receivedSeqs).toEqual(simulatedSeqs);
    expect(client.duplicates).toEqual([]);
    expect(client.getOutOfOrder()).toBe(false);
    client.ws.close();
  });
});
