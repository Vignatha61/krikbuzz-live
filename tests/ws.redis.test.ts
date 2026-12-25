import http from 'node:http';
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
import {
  InMemoryPubSubAdapter,
  InMemoryPubSubBroker,
  REDIS_MATCH_EVENTS_CHANNEL,
  RedisPubSubAdapter,
  normalizeRedisConnectionConfig,
  type PubSubAdapter,
  type PubSubMessage,
} from '../src/server/redisAdapter.ts';
import { MatchWebSocketHub } from '../src/server/wsHub.ts';
import type { ChatMessageDTO, WsServerMessage } from '../src/shared/types.ts';

interface TestWsClient {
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

function connectTestClient(url: string): TestWsClient {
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
    const timer = setTimeout(() => reject(new Error('WS connected timeout')), 5000);
    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString()) as WsServerMessage;
      if (msg.type === 'ball') {
        if (seenSeqs.has(msg.seq)) {
          duplicateSeqs.push(msg.seq);
        }
        seenSeqs.add(msg.seq);
        const prev = ballSeqs[ballSeqs.length - 1];
        if (prev !== undefined && msg.seq <= prev) {
          outOfOrder = true;
        }
        ballSeqs.push(msg.seq);
        if (msg.replayed) {
          replayedSeqs.push(msg.seq);
        } else {
          liveSeqs.push(msg.seq);
        }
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
    waitForBallCount: (count, timeoutMs = 5000) => {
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
    waitForChatCount: (count, timeoutMs = 5000) => {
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

describe('G1: Redis Pub/Sub multi-instance WebSocket scaling (in-memory pub/sub emulator)', () => {
  let serverA: http.Server;
  let serverB: http.Server;
  let hubA: MatchWebSocketHub;
  let hubB: MatchWebSocketHub;
  let portA = 0;
  let portB = 0;
  let broker: InMemoryPubSubBroker;

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    delete process.env.DATABASE_URL;
    delete process.env.REDIS_URL;
    delete process.env.GEMINI_API_KEY;
    await initDatabase({ pgliteDataDir: 'memory://', autoMigrate: true });
    await ensureDemoMatchSeeded();

    broker = new InMemoryPubSubBroker();
    const adapterA = new InMemoryPubSubAdapter(broker);
    const adapterB = new InMemoryPubSubAdapter(broker);

    const appA = createApiApp();
    const appB = createApiApp();
    serverA = http.createServer(appA);
    serverB = http.createServer(appB);

    hubA = new MatchWebSocketHub(serverA, '/ws', {
      pubSubAdapter: adapterA,
      instanceId: 'instance-a',
    });
    hubB = new MatchWebSocketHub(serverB, '/ws', {
      pubSubAdapter: adapterB,
      instanceId: 'instance-b',
    });

    // Simulate engine running on Instance A publishing deliveries through hubA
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
  });

  afterAll(async () => {
    await hubA.close();
    await hubB.close();
    await Promise.all([
      new Promise<void>((resolve) => serverA.close(() => resolve())),
      new Promise<void>((resolve) => serverB.close(() => resolve())),
    ]);
    broker.clear();
    await closeDatabase();
  });

  it('fans out deliveries and chat from Instance A to clients on Instance B without duplicates or self-loop', async () => {
    const detail = await getMatchDetail(DEMO_MATCH_ID);
    const currentSeq = detail?.currentSeq ?? 0;

    const clientA = connectTestClient(`ws://127.0.0.1:${portA}/ws?matchId=${DEMO_MATCH_ID}&since=${currentSeq}`);
    const clientB = connectTestClient(`ws://127.0.0.1:${portB}/ws?matchId=${DEMO_MATCH_ID}&since=${currentSeq}`);

    await Promise.all([clientA.connected, clientB.connected]);

    const publishedSeqs: number[] = [];
    for (let i = 0; i < 6; i++) {
      const { ball } = await simulateNextBall(DEMO_MATCH_ID, { skipAiCommentary: true });
      publishedSeqs.push(ball.seq);
    }

    await Promise.all([
      clientA.waitForBallCount(6),
      clientB.waitForBallCount(6),
    ]);

    // Both clients received the exact 6 deliveries in strictly increasing order with 0 duplicates
    expect(clientA.ballSeqs).toEqual(publishedSeqs);
    expect(clientB.ballSeqs).toEqual(publishedSeqs);
    expect(clientA.duplicateSeqs).toEqual([]);
    expect(clientB.duplicateSeqs).toEqual([]);
    expect(clientA.getOutOfOrder()).toBe(false);
    expect(clientB.getOutOfOrder()).toBe(false);

    // Cross-instance chat broadcast from hubA reaches clientB on hubB
    const chatMsg: ChatMessageDTO = {
      id: 'chat-cross-1',
      matchId: DEMO_MATCH_ID,
      userId: 'user-1',
      userName: 'Fan One',
      userRole: 'fan',
      text: 'Great bowling spell!',
      createdAt: new Date().toISOString(),
    };
    hubA.broadcastChat(DEMO_MATCH_ID, chatMsg);

    await Promise.all([
      clientA.waitForChatCount(1),
      clientB.waitForChatCount(1),
    ]);

    expect(clientA.chatMessages).toHaveLength(1);
    expect(clientB.chatMessages).toHaveLength(1);
    expect(clientB.chatMessages[0]!.text).toBe('Great bowling spell!');

    // Cross-match isolation: chat for another matchId does NOT leak to DEMO_MATCH_ID subscribers
    hubA.broadcastChat('other-match-id', {
      ...chatMsg,
      id: 'chat-other-match',
      matchId: 'other-match-id',
      text: 'Should not leak',
    });

    await new Promise((r) => setTimeout(r, 40));
    expect(clientA.chatMessages).toHaveLength(1);
    expect(clientB.chatMessages).toHaveLength(1);

    await Promise.all([clientA.close(), clientB.close()]);
  });

  it('preserves ordered historical replay before live cross-instance events on Instance B', async () => {
    const first = await simulateNextBall(DEMO_MATCH_ID, { skipAiCommentary: true });
    const disconnectAtSeq = first.ball.seq;

    // Publish 5 balls while client is disconnected from Instance B
    const missedSeqs: number[] = [];
    for (let i = 0; i < 5; i++) {
      const res = await simulateNextBall(DEMO_MATCH_ID, { skipAiCommentary: true });
      missedSeqs.push(res.ball.seq);
    }

    // Reconnect client to Instance B with since=disconnectAtSeq
    const reconnectingClient = connectTestClient(
      `ws://127.0.0.1:${portB}/ws?matchId=${DEMO_MATCH_ID}&since=${disconnectAtSeq}`,
    );
    await reconnectingClient.connected;

    // Publish 3 more live balls on Instance A after reconnect
    const liveSeqs: number[] = [];
    for (let i = 0; i < 3; i++) {
      const res = await simulateNextBall(DEMO_MATCH_ID, { skipAiCommentary: true });
      liveSeqs.push(res.ball.seq);
    }

    await reconnectingClient.waitForBallCount(8);

    expect(reconnectingClient.replayedSeqs).toEqual(missedSeqs);
    expect(reconnectingClient.liveSeqs).toEqual(liveSeqs);
    expect(reconnectingClient.ballSeqs).toEqual([...missedSeqs, ...liveSeqs]);
    expect(reconnectingClient.duplicateSeqs).toEqual([]);
    expect(reconnectingClient.getOutOfOrder()).toBe(false);

    await reconnectingClient.close();
  });

  it('maintains single-instance operation when REDIS_URL is unset and tolerates Redis publish errors', async () => {
    // 1. No REDIS_URL => single-instance mode (pubSubAdapter is null)
    const standaloneServer = http.createServer(createApiApp());
    const standaloneHub = new MatchWebSocketHub(standaloneServer, '/ws');
    expect(standaloneHub.getPubSubAdapter()).toBeNull();
    await standaloneHub.close();

    // 2. Failing PubSubAdapter does not crash or block local client broadcast
    const failingAdapter: PubSubAdapter = {
      isReady: false,
      async publish(_channel: string, _msg: PubSubMessage) {
        throw new Error('Redis connection lost');
      },
      async subscribe() {
        // no-op
      },
      async close() {
        // no-op
      },
    };

    const resilientServer = http.createServer(createApiApp());
    const resilientHub = new MatchWebSocketHub(resilientServer, '/ws', {
      pubSubAdapter: failingAdapter,
      instanceId: 'resilient-instance',
    });

    await new Promise<void>((resolve) => {
      resilientServer.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = resilientServer.address();
    const resilientPort = typeof addr === 'object' && addr ? addr.port : 0;

    const detail = await getMatchDetail(DEMO_MATCH_ID);
    const localClient = connectTestClient(
      `ws://127.0.0.1:${resilientPort}/ws?matchId=${DEMO_MATCH_ID}&since=${detail?.currentSeq ?? 0}`,
    );
    await localClient.connected;

    resilientHub.broadcastChat(DEMO_MATCH_ID, {
      id: 'chat-local-resilient',
      matchId: DEMO_MATCH_ID,
      userId: 'u-resilient',
      userName: 'Fan',
      userRole: 'fan',
      text: 'Still works without Redis!',
      createdAt: new Date().toISOString(),
    });

    await localClient.waitForChatCount(1);
    expect(localClient.chatMessages[0]!.text).toBe('Still works without Redis!');

    await localClient.close();
    await resilientHub.close();
    await new Promise<void>((resolve) => resilientServer.close(() => resolve()));
  });

  it('normalizes Upstash URLs to TLS and defers subscribe cleanly before socket ready', async () => {
    const upstashConfig = normalizeRedisConnectionConfig(
      '"redis://default:token@demo-cluster.upstash.io:6379"',
    );
    expect(upstashConfig.url.startsWith('rediss://')).toBe(true);
    expect(upstashConfig.tls).toEqual({ servername: 'demo-cluster.upstash.io' });

    const cliQuotedConfig = normalizeRedisConnectionConfig(
      'redis-cli --tls -u "rediss://default:token@demo-cluster.upstash.io:6379"',
    );
    expect(cliQuotedConfig.url).toBe('rediss://default:token@demo-cluster.upstash.io:6379');
    expect(cliQuotedConfig.tls).toEqual({ servername: 'demo-cluster.upstash.io' });

    const localConfig = normalizeRedisConnectionConfig('redis://127.0.0.1:6379');
    expect(localConfig.url).toBe('redis://127.0.0.1:6379');
    expect(localConfig.tls).toBeUndefined();

    // Deferred subscribe on an offline adapter must NOT throw or trigger enableOfflineQueue error
    const adapter = new RedisPubSubAdapter('redis://127.0.0.1:1', {
      lazyConnect: true,
      retryStrategy: () => null,
    });
    await expect(
      adapter.subscribe(REDIS_MATCH_EVENTS_CHANNEL, () => {}),
    ).resolves.toBeUndefined();

    // Fatal WRONGPASS error circuit-breaks cleanly without throwing or retrying forever
    const internalSub = (adapter as unknown as { subClient: { emit: (ev: string, err: Error) => void } }).subClient;
    internalSub.emit('error', new Error('WRONGPASS invalid username-password pair'));
    expect(adapter.isReady).toBe(false);

    await adapter.close();
  });
});
