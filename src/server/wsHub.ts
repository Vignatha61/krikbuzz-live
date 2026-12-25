import type { Server as HttpServer } from 'node:http';
import { WebSocketServer, WebSocket } from 'ws';
import type {
  BallDTO,
  ChatMessageDTO,
  InningsSummaryDTO,
  LeaderboardEntryDTO,
  MatchDetailDTO,
  MatchSummaryDTO,
  WsServerMessage,
} from '../shared/types.ts';
import { getAllBallsSince, getMatchDetail } from './cricketEngine.ts';
import { getExpectedOrigin } from './googleOAuth.ts';
import {
  REDIS_MATCH_EVENTS_CHANNEL,
  createPubSubAdapter,
  type PubSubAdapter,
  type PubSubMessage,
} from './redisAdapter.ts';

interface TrackedClient {
  ws: WebSocket;
  matchId: string;
  ip: string;
  lastSentSeq: number;
  replaying: boolean;
  buffer: Array<{ seq: number; payload: string }>;
  isAlive: boolean;
  frameCount: number;
  frameWindowStart: number;
}

export interface WebSocketHubOptions {
  maxClients?: number;
  maxPerIp?: number;
  maxFramesPer10s?: number;
  redisUrl?: string;
  redisChannel?: string;
  pubSubAdapter?: PubSubAdapter;
  instanceId?: string;
  fetchMatchDetail?: (matchId: string) => Promise<MatchDetailDTO | null>;
  fetchBallsSince?: (matchId: string, sinceSeq: number) => Promise<BallDTO[]>;
}

function extractClientIp(req: import('node:http').IncomingMessage): string {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.trim()) {
    return forwarded.split(',')[0]!.trim();
  }
  return req.socket.remoteAddress || 'unknown';
}

function isAllowedWsOrigin(req: import('node:http').IncomingMessage): boolean {
  const originHeader = req.headers.origin;
  if (!originHeader) return true; // CLI / non-browser WebSocket clients do not send Origin
  try {
    const parsedOrigin = new URL(originHeader).origin;
    if (parsedOrigin === getExpectedOrigin()) return true;
    const forwardedHost =
      typeof req.headers['x-forwarded-host'] === 'string'
        ? req.headers['x-forwarded-host'].split(',')[0]!.trim()
        : '';
    const hostHeader = typeof req.headers.host === 'string' ? req.headers.host.trim() : '';
    const candidateHost = forwardedHost || hostHeader;
    if (candidateHost) {
      if (parsedOrigin === `https://${candidateHost}` || parsedOrigin === `http://${candidateHost}`) {
        return true;
      }
    }
    return false;
  } catch {
    return false;
  }
}

export class MatchWebSocketHub {
  private readonly instanceId: string;
  private readonly redisChannel: string;
  private readonly pubSubAdapter: PubSubAdapter | null;
  private readonly wss: WebSocketServer;
  private readonly rooms = new Map<string, Set<TrackedClient>>();
  private readonly ipCounts = new Map<string, number>();
  private readonly heartbeatTimer: NodeJS.Timeout;
  private readonly maxClients: number;
  private readonly maxPerIp: number;
  private readonly maxFramesPer10s: number;
  private readonly fetchMatchDetailFn: (matchId: string) => Promise<MatchDetailDTO | null>;
  private readonly fetchBallsSinceFn: (matchId: string, sinceSeq: number) => Promise<BallDTO[]>;

  private readonly upgradeHandler: (req: import('node:http').IncomingMessage, socket: import('node:stream').Duplex, head: Buffer) => void;
  private readonly httpServer: HttpServer;

  constructor(server: HttpServer, path = '/ws', options: WebSocketHubOptions = {}) {
    this.maxClients = options.maxClients ?? 2000;
    this.maxPerIp = options.maxPerIp ?? 120;
    this.maxFramesPer10s = options.maxFramesPer10s ?? 20;
    this.fetchMatchDetailFn = options.fetchMatchDetail ?? getMatchDetail;
    this.fetchBallsSinceFn = options.fetchBallsSince ?? getAllBallsSince;
    this.redisChannel = options.redisChannel?.trim() || REDIS_MATCH_EVENTS_CHANNEL;
    this.instanceId =
      options.instanceId ??
      (typeof crypto !== 'undefined' && crypto.randomUUID
        ? crypto.randomUUID()
        : `hub_${Date.now()}_${Math.random().toString(36).slice(2)}`);

    this.pubSubAdapter = options.pubSubAdapter ?? createPubSubAdapter(options.redisUrl);
    if (this.pubSubAdapter) {
      void this.pubSubAdapter
        .subscribe(this.redisChannel, (msg) => {
          this.handleRemotePubSubMessage(msg);
        })
        .catch((err) => {
          console.warn('[ws] PubSub subscribe failed:', err instanceof Error ? err.message : err);
        });
    }

    this.wss = new WebSocketServer({
      noServer: true,
      perMessageDeflate: false,
      maxPayload: 16 * 1024,
    });

    this.wss.on('connection', (ws, req) => {
      void this.handleConnection(ws, req.url ?? path, extractClientIp(req));
    });

    this.upgradeHandler = (req, socket, head) => {
      let pathname = '';
      try {
        pathname = new URL(req.url ?? '/', 'http://localhost').pathname;
      } catch {
        socket.destroy();
        return;
      }
      if (pathname !== path) {
        return;
      }
      socket.on('error', () => {
        // Prevent uncaught socket errors on abrupt proxy disconnects during upgrade
      });

      if (!isAllowedWsOrigin(req)) {
        socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }

      const ip = extractClientIp(req);
      const currentIpCount = this.ipCounts.get(ip) ?? 0;
      if (this.getClientCount() >= this.maxClients || currentIpCount >= this.maxPerIp) {
        socket.write('HTTP/1.1 429 Too Many Requests\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }

      try {
        this.wss.handleUpgrade(req, socket, head, (ws) => {
          this.wss.emit('connection', ws, req);
        });
      } catch {
        socket.destroy();
      }
    };

    server.on('upgrade', this.upgradeHandler);

    this.heartbeatTimer = setInterval(() => {
      for (const clients of this.rooms.values()) {
        for (const client of clients) {
          if (!client.isAlive) {
            client.ws.terminate();
            this.removeClient(client);
            continue;
          }
          client.isAlive = false;
          if (client.ws.readyState === WebSocket.OPEN) {
            client.ws.ping();
          }
        }
      }
    }, 25_000);
    this.heartbeatTimer.unref?.();
    this.httpServer = server;
  }

  private getRoom(matchId: string): Set<TrackedClient> {
    let room = this.rooms.get(matchId);
    if (!room) {
      room = new Set<TrackedClient>();
      this.rooms.set(matchId, room);
    }
    return room;
  }

  private removeClient(client: TrackedClient): void {
    const room = this.rooms.get(client.matchId);
    if (!room || !room.has(client)) return;
    room.delete(client);
    if (room.size === 0) {
      this.rooms.delete(client.matchId);
    }
    const prevCount = this.ipCounts.get(client.ip) ?? 0;
    if (prevCount <= 1) {
      this.ipCounts.delete(client.ip);
    } else {
      this.ipCounts.set(client.ip, prevCount - 1);
    }
  }

  private safeSend(ws: WebSocket, payload: string): boolean {
    if (ws.readyState !== WebSocket.OPEN) return false;
    try {
      ws.send(payload);
      return true;
    } catch {
      return false;
    }
  }

  private async handleConnection(ws: WebSocket, rawUrl: string, ip: string): Promise<void> {
    let matchId = 'demo';
    let sinceSeq = 0;

    try {
      const url = new URL(rawUrl, 'http://localhost');
      const queryMatch = url.searchParams.get('matchId')?.trim();
      if (queryMatch && /^[a-zA-Z0-9_-]{1,64}$/.test(queryMatch)) {
        matchId = queryMatch;
      }
      const querySince = url.searchParams.get('since');
      if (querySince !== null) {
        const parsed = Number.parseInt(querySince, 10);
        if (Number.isFinite(parsed) && parsed >= 0) {
          sinceSeq = parsed;
        }
      }
    } catch {
      // Fall back to demo/0
    }

    const client: TrackedClient = {
      ws,
      matchId,
      ip,
      lastSentSeq: sinceSeq,
      replaying: true,
      buffer: [],
      isAlive: true,
      frameCount: 0,
      frameWindowStart: Date.now(),
    };

    // Register BEFORE awaiting DB queries so live events are buffered instead of lost
    this.getRoom(matchId).add(client);
    this.ipCounts.set(ip, (this.ipCounts.get(ip) ?? 0) + 1);

    ws.on('pong', () => {
      client.isAlive = true;
    });

    ws.on('message', (raw) => {
      const now = Date.now();
      if (now - client.frameWindowStart > 10_000) {
        client.frameWindowStart = now;
        client.frameCount = 0;
      }
      client.frameCount += 1;
      if (client.frameCount > this.maxFramesPer10s) {
        this.removeClient(client);
        if (ws.readyState === WebSocket.OPEN) {
          ws.close(1008, 'Frame rate limit exceeded');
        }
        return;
      }

      try {
        const parsed = JSON.parse(raw.toString()) as { type?: string };
        if (parsed.type === 'ping') {
          this.safeSend(ws, JSON.stringify({ type: 'pong', ts: now } satisfies WsServerMessage));
        }
      } catch {
        // Ignore malformed client frames
      }
    });

    ws.on('close', () => {
      this.removeClient(client);
    });

    ws.on('error', () => {
      this.removeClient(client);
    });

    try {
      const [detail, missed] = await Promise.all([
        this.fetchMatchDetailFn(matchId),
        this.fetchBallsSinceFn(matchId, sinceSeq),
      ]);

      if (!detail || ws.readyState !== WebSocket.OPEN) {
        client.replaying = false;
        client.buffer.length = 0;
        this.removeClient(client);
        if (!detail && ws.readyState === WebSocket.OPEN) {
          ws.close(1008, 'Match not found');
        }
        return;
      }

      const matchSummary: MatchSummaryDTO = {
        id: detail.id,
        seriesName: detail.seriesName,
        teamA: detail.teamA,
        teamB: detail.teamB,
        teamAShort: detail.teamAShort,
        teamBShort: detail.teamBShort,
        venue: detail.venue,
        oversPerInnings: detail.oversPerInnings,
        status: detail.status,
        matchType: detail.matchType,
        gender: detail.gender,
        category: detail.category,
        teamAImg: detail.teamAImg,
        teamBImg: detail.teamBImg,
        scheduledAt: detail.scheduledAt,
        matchStarted: detail.matchStarted,
        matchEnded: detail.matchEnded,
        provider: detail.provider,
        lastSyncedAt: detail.lastSyncedAt,
        cycleNumber: detail.cycleNumber,
        currentInnings: detail.currentInnings,
        battingTeam: detail.battingTeam,
        bowlingTeam: detail.bowlingTeam,
        target: detail.target,
        firstInningsRuns: detail.firstInningsRuns,
        firstInningsWickets: detail.firstInningsWickets,
        firstInningsOvers: detail.firstInningsOvers,
        resultText: detail.resultText,
        currentSeq: detail.currentSeq,
        totalRuns: detail.totalRuns,
        wickets: detail.wickets,
        legalBalls: detail.legalBalls,
        overs: detail.overs,
        runRate: detail.runRate,
        requiredRunRate: detail.requiredRunRate,
        currentOverNumber: detail.currentOverNumber,
        nextPredictableOver: detail.nextPredictableOver,
        striker: detail.striker,
        nonStriker: detail.nonStriker,
        currentBowler: detail.currentBowler,
        recentChips: detail.recentChips,
        updatedAt: detail.updatedAt,
      };

      // Replay missed balls strictly in ascending seq order.
      // Attach the full match summary only on the final replayed ball to keep replay frames lean.
      let replayedCount = 0;
      const lastMissedSeq = missed.length > 0 ? missed[missed.length - 1]!.seq : -1;
      for (const ball of missed) {
        if (ball.seq <= client.lastSentSeq) continue;
        const msg: WsServerMessage = {
          type: 'ball',
          seq: ball.seq,
          replayed: true,
          ball,
          ...(ball.seq === lastMissedSeq ? { match: matchSummary } : {}),
        };
        if (!this.safeSend(ws, JSON.stringify(msg))) break;
        client.lastSentSeq = ball.seq;
        replayedCount += 1;
      }

      // Drain buffered live events strictly after lastSentSeq, deduplicated and ordered
      const drained = client.buffer
        .filter((item) => item.seq > client.lastSentSeq)
        .sort((a, b) => a.seq - b.seq);
      client.buffer.length = 0;

      for (const item of drained) {
        if (item.seq <= client.lastSentSeq) continue;
        if (!this.safeSend(ws, item.payload)) break;
        client.lastSentSeq = item.seq;
      }

      client.replaying = false;

      const connectedMsg: WsServerMessage = {
        type: 'connected',
        matchId,
        latestSeq: Math.max(detail.currentSeq, client.lastSentSeq),
        replayedCount,
      };
      this.safeSend(ws, JSON.stringify(connectedMsg));
    } catch (err) {
      console.error('WebSocket replay error:', err);
      client.replaying = false;
      client.buffer.length = 0;
    }
  }

  private handleRemotePubSubMessage(msg: PubSubMessage): void {
    if (msg.originInstanceId === this.instanceId) {
      return; // Discard self-originating messages to avoid duplicate delivery
    }
    const room = this.rooms.get(msg.matchId);
    if (!room || room.size === 0) return;

    if (msg.event.type === 'ball') {
      const ball = msg.event.ball;
      const payload = JSON.stringify(msg.event);
      for (const client of room) {
        if (client.replaying) {
          if (client.buffer.length < 250) {
            client.buffer.push({ seq: ball.seq, payload });
          }
          continue;
        }
        if (ball.seq <= client.lastSentSeq) continue;
        if (this.safeSend(client.ws, payload)) {
          client.lastSentSeq = ball.seq;
        }
      }
      return;
    }

    const payload = JSON.stringify(msg.event);
    for (const client of room) {
      this.safeSend(client.ws, payload);
    }
  }

  broadcastBall(ball: BallDTO, match: MatchSummaryDTO): void {
    const event: WsServerMessage = {
      type: 'ball',
      seq: ball.seq,
      replayed: false,
      ball,
      match,
    };
    const payload = JSON.stringify(event);

    const room = this.rooms.get(ball.matchId);
    if (room && room.size > 0) {
      for (const client of room) {
        if (client.replaying) {
          if (client.buffer.length < 250) {
            client.buffer.push({ seq: ball.seq, payload });
          }
          continue;
        }
        if (ball.seq <= client.lastSentSeq) continue;
        if (this.safeSend(client.ws, payload)) {
          client.lastSentSeq = ball.seq;
        }
      }
    }

    if (this.pubSubAdapter) {
      void this.pubSubAdapter
        .publish(this.redisChannel, {
          originInstanceId: this.instanceId,
          matchId: ball.matchId,
          event,
        })
        .catch((err) => {
          console.warn('[ws] PubSub publish failed:', err instanceof Error ? err.message : err);
        });
    }
  }

  broadcastBallCommentary(matchId: string, seq: number, aiCommentary: string): void {
    this.broadcastGeneric(matchId, {
      type: 'ball_commentary',
      seq,
      matchId,
      aiCommentary,
    });
  }

  broadcastChat(matchId: string, message: ChatMessageDTO): void {
    this.broadcastGeneric(matchId, {
      type: 'chat',
      message,
    });
  }

  broadcastLeaderboard(matchId: string, entries: LeaderboardEntryDTO[]): void {
    this.broadcastGeneric(matchId, {
      type: 'leaderboard',
      matchId,
      entries,
    });
  }

  broadcastInningsSummary(matchId: string, summary: InningsSummaryDTO): void {
    this.broadcastGeneric(matchId, {
      type: 'innings_summary',
      matchId,
      summary,
    });
  }

  broadcastMatchUpdate(match: MatchDetailDTO): void {
    this.broadcastGeneric(match.id, {
      type: 'match_update',
      match,
    });
  }

  private broadcastGeneric(matchId: string, msg: WsServerMessage): void {
    const room = this.rooms.get(matchId);
    const payload = JSON.stringify(msg);
    if (room && room.size > 0) {
      for (const client of room) {
        this.safeSend(client.ws, payload);
      }
    }

    if (this.pubSubAdapter) {
      void this.pubSubAdapter
        .publish(this.redisChannel, {
          originInstanceId: this.instanceId,
          matchId,
          event: msg,
        })
        .catch((err) => {
          console.warn('[ws] PubSub publish failed:', err instanceof Error ? err.message : err);
        });
    }
  }

  getClientCount(matchId?: string): number {
    if (matchId) {
      return this.rooms.get(matchId)?.size ?? 0;
    }
    let total = 0;
    for (const room of this.rooms.values()) {
      total += room.size;
    }
    return total;
  }

  getInstanceId(): string {
    return this.instanceId;
  }

  getPubSubAdapter(): PubSubAdapter | null {
    return this.pubSubAdapter;
  }

  async close(): Promise<void> {
    clearInterval(this.heartbeatTimer);
    this.httpServer.off('upgrade', this.upgradeHandler);
    if (this.pubSubAdapter) {
      await this.pubSubAdapter.close();
    }
    return new Promise((resolve) => {
      for (const room of this.rooms.values()) {
        for (const client of room) {
          client.ws.terminate();
        }
      }
      this.rooms.clear();
      this.ipCounts.clear();
      this.wss.close(() => resolve());
    });
  }
}
