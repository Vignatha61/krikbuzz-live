import http from 'node:http';
import dotenv from 'dotenv';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { closeDatabase, initDatabase } from '../src/db/index.ts';
import { DEMO_MATCH_ID } from '../src/db/seedData.ts';
import { createApiApp } from '../src/server/app.ts';
import {
  ensureDemoMatchSeeded,
  getMatchDetail,
  setEngineCallbacks,
  simulateNextBall,
} from '../src/server/cricketEngine.ts';
import { RedisPubSubAdapter } from '../src/server/redisAdapter.ts';
import { MatchWebSocketHub } from '../src/server/wsHub.ts';
import type { ChatMessageDTO, WsServerMessage } from '../src/shared/types.ts';

dotenv.config();

const REDIS_URL = process.env.REDIS_URL?.trim() ?? '';
const HAS_REAL_REDIS = REDIS_URL.length > 0;

interface LiveTestClient {
  ws: WebSocket;
  connected: Promise<void>;
  ballSeqs: number[];
  duplicateSeqs: number[];
  replayedSeqs: number[];
  liveSeqs: number[];
  chatMessages: ChatMessageDTO[];
  getOutOfOrder: () => boolean;
  waitForBallCount: (count: number, timeoutMs?: number) => Promise<void>;
  waitForChatCount: (count: number, timeoutMs?: number) => Promise<void>;
  close: () => Promise<void>;
}

function connectLiveClient(url: string): LiveTestClient {
  const ballSeqs: number[] = [];
  const duplicateSeqs: number[] = [];
  const replayedSeqs: number[] = [];
  const liveSeqs: number[] = [];
  const chatMessages: ChatMessageDTO[] = [];
  const seenSeqs = new Set<number>();
  let outOfOrder = false;
  let connectedAtLeastOnce = false;

  const ws = new WebSocket(url);
  const ballWaiters: Array<{ target: number; resolve: () => void }> = [];
  const chatWaiters: Array<{ target: number; resolve: () => void }> = [];

  const connected = new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('WS connected timeout')), 8000);
    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString()) as WsServerMessage;
      if (msg.type === 'ball') {
        if (seenSeqs.has(msg.seq)) duplicateSeqs.push(msg.seq);
        seenSeqs.add(msg.seq);
        const prev = ballSeqs[ballSeqs.length - 1];
        if (prev !== undefined && msg.seq <= prev) outOfOrder = true;
        ballSeqs.push(msg.seq);
        if (msg.replayed) replayedSeqs.push(msg.seq);
        else liveSeqs.push(msg.seq);

        for (let i = ballWaiters.length - 1; i >= 0; i--) {
          if (ballSeqs.length >= ballWaiters[i]!.target) {
            ballWaiters[i]!.resolve();
            ballWaiters.splice(i, 1);
          }
        }
      } else if (msg.type === 'chat') {
        chatMessages.push(msg.message);
        for (let i = chatWaiters.length - 1; i >= 0; i--) {
          if (chatMessages.length >= chatWaiters[i]!.target) {
            chatWaiters[i]!.resolve();
            chatWaiters.splice(i, 1);
          }
        }
      } else if (msg.type === 'connected') {
        connectedAtLeastOnce = true;
        clearTimeout(timer);
        resolve();
      }
    });
    ws.on('error', (err) => {
      clearTimeout(timer);
      if (!connectedAtLeastOnce) reject(err);
    });
  });

  return {
    ws,
    connected,
    ballSeqs,
    duplicateSeqs,
    replayedSeqs,
    liveSeqs,
    chatMessages,
    getOutOfOrder: () => outOfOrder,
    waitForBallCount: (count, timeoutMs = 8000) => {
      if (ballSeqs.length >= count) return Promise.resolve();
      return new Promise((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error(`Timed out waiting for ${count} balls, got ${ballSeqs.length}`)),
          timeoutMs,
        );
        ballWaiters.push({
          target: count,
          resolve: () => {
            clearTimeout(timer);
            resolve();
          },
        });
      });
    },
    waitForChatCount: (count, timeoutMs = 8000) => {
      if (chatMessages.length >= count) return Promise.resolve();
      return new Promise((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error(`Timed out waiting for ${count} chat messages, got ${chatMessages.length}`)),
          timeoutMs,
        );
        chatWaiters.push({
          target: count,
          resolve: () => {
            clearTimeout(timer);
            resolve();
          },
        });
      });
    },
    close: () =>
      new Promise((resolve) => {
        if (ws.readyState === WebSocket.CLOSED) {
          resolve();
          return;
        }
        ws.once('close', () => resolve());
        ws.close();
      }),
  };
}

describe.skipIf(!HAS_REAL_REDIS)(
  'G1 Live Upstash Redis Pub/Sub multi-instance WebSocket integration (TLS ioredis)',
  () => {
    const isolatedChannel = `krikbuzz:test:redis:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`;
    let adapterA: RedisPubSubAdapter;
    let adapterB: RedisPubSubAdapter;
    let serverA: http.Server;
    let serverB: http.Server;
    let hubA: MatchWebSocketHub;
    let hubB: MatchWebSocketHub;
    let portA = 0;
    let portB = 0;

    beforeAll(async () => {
      process.env.NODE_ENV = 'test';
      delete process.env.DATABASE_URL;
      delete process.env.GEMINI_API_KEY;

      await initDatabase({ pgliteDataDir: 'memory://', autoMigrate: true });
      await ensureDemoMatchSeeded();

      adapterA = new RedisPubSubAdapter(REDIS_URL);
      adapterB = new RedisPubSubAdapter(REDIS_URL);

      serverA = http.createServer(createApiApp());
      serverB = http.createServer(createApiApp());

      hubA = new MatchWebSocketHub(serverA, '/ws', {
        pubSubAdapter: adapterA,
        redisChannel: isolatedChannel,
        instanceId: `live-instance-a-${Date.now()}`,
      });
      hubB = new MatchWebSocketHub(serverB, '/ws', {
        pubSubAdapter: adapterB,
        redisChannel: isolatedChannel,
        instanceId: `live-instance-b-${Date.now()}`,
      });

      await Promise.all([adapterA.waitUntilReady(12_000), adapterB.waitUntilReady(12_000)]);

      setEngineCallbacks({
        onBall: (ball, match) => hubA.broadcastBall(ball, match),
      });

      await Promise.all([
        new Promise<void>((resolve) => {
          serverA.listen(0, '127.0.0.1', () => {
            const addr = serverA.address();
            portA = typeof addr === 'object' && addr ? addr.port : 0;
            resolve();
          });
        }),
        new Promise<void>((resolve) => {
          serverB.listen(0, '127.0.0.1', () => {
            const addr = serverB.address();
            portB = typeof addr === 'object' && addr ? addr.port : 0;
            resolve();
          });
        }),
      ]);
    }, 20_000);

    afterAll(async () => {
      await hubA?.close();
      await hubB?.close();
      await Promise.all([
        serverA ? new Promise<void>((resolve) => serverA.close(() => resolve())) : Promise.resolve(),
        serverB ? new Promise<void>((resolve) => serverB.close(() => resolve())) : Promise.resolve(),
      ]);
      await closeDatabase();
    });

    it('connects over TLS and responds PONG to PING on both instances', async () => {
      const [pongA, pongB] = await Promise.all([adapterA.ping(), adapterB.ping()]);
      expect(pongA).toBe('PONG');
      expect(pongB).toBe('PONG');
      expect(adapterA.isReady).toBe(true);
      expect(adapterB.isReady).toBe(true);
    });

    it('delivers cross-instance balls and chat across real Upstash Redis Pub/Sub with zero loss or duplicates', async () => {
      const detail = await getMatchDetail(DEMO_MATCH_ID);
      const startSeq = detail?.currentSeq ?? 0;

      const clientA = connectLiveClient(`ws://127.0.0.1:${portA}/ws?matchId=${DEMO_MATCH_ID}&since=${startSeq}`);
      const clientB = connectLiveClient(`ws://127.0.0.1:${portB}/ws?matchId=${DEMO_MATCH_ID}&since=${startSeq}`);
      await Promise.all([clientA.connected, clientB.connected]);

      const publishedSeqs: number[] = [];
      for (let i = 0; i < 5; i++) {
        const { ball } = await simulateNextBall(DEMO_MATCH_ID, { skipAiCommentary: true });
        publishedSeqs.push(ball.seq);
      }

      await Promise.all([clientA.waitForBallCount(5), clientB.waitForBallCount(5)]);

      expect(clientA.ballSeqs).toEqual(publishedSeqs);
      expect(clientB.ballSeqs).toEqual(publishedSeqs);
      expect(clientA.duplicateSeqs).toEqual([]);
      expect(clientB.duplicateSeqs).toEqual([]);
      expect(clientA.getOutOfOrder()).toBe(false);
      expect(clientB.getOutOfOrder()).toBe(false);

      const chatMsg: ChatMessageDTO = {
        id: `redis-live-chat-${Date.now()}`,
        matchId: DEMO_MATCH_ID,
        userId: 'live-redis-user',
        userName: 'Upstash Fan',
        userRole: 'fan',
        text: 'Cross-instance Redis Pub/Sub chat verified!',
        createdAt: new Date().toISOString(),
      };
      hubA.broadcastChat(DEMO_MATCH_ID, chatMsg);

      await Promise.all([clientA.waitForChatCount(1), clientB.waitForChatCount(1)]);
      expect(clientA.chatMessages).toHaveLength(1);
      expect(clientB.chatMessages).toHaveLength(1);
      expect(clientB.chatMessages[0]!.text).toBe(chatMsg.text);

      await Promise.all([clientA.close(), clientB.close()]);
    }, 20_000);

    it('preserves ordered reconnect replay followed by live cross-instance Upstash deliveries', async () => {
      const anchor = await simulateNextBall(DEMO_MATCH_ID, { skipAiCommentary: true });
      const disconnectSeq = anchor.ball.seq;

      const missedSeqs: number[] = [];
      for (let i = 0; i < 4; i++) {
        const res = await simulateNextBall(DEMO_MATCH_ID, { skipAiCommentary: true });
        missedSeqs.push(res.ball.seq);
      }

      const reconnectingB = connectLiveClient(
        `ws://127.0.0.1:${portB}/ws?matchId=${DEMO_MATCH_ID}&since=${disconnectSeq}`,
      );
      await reconnectingB.connected;

      const liveSeqs: number[] = [];
      for (let i = 0; i < 3; i++) {
        const res = await simulateNextBall(DEMO_MATCH_ID, { skipAiCommentary: true });
        liveSeqs.push(res.ball.seq);
      }

      await reconnectingB.waitForBallCount(7);

      expect(reconnectingB.replayedSeqs).toEqual(missedSeqs);
      expect(reconnectingB.liveSeqs).toEqual(liveSeqs);
      expect(reconnectingB.ballSeqs).toEqual([...missedSeqs, ...liveSeqs]);
      expect(reconnectingB.duplicateSeqs).toEqual([]);
      expect(reconnectingB.getOutOfOrder()).toBe(false);

      await reconnectingB.close();
    }, 20_000);
  },
);
