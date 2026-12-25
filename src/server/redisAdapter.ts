import Redis, { type RedisOptions } from 'ioredis';
import type { WsServerMessage } from '../shared/types.ts';

export const REDIS_MATCH_EVENTS_CHANNEL = 'krikbuzz:matches:events';

export interface PubSubMessage {
  originInstanceId: string;
  matchId: string;
  event: WsServerMessage;
}

export interface PubSubAdapter {
  readonly isReady: boolean;
  publish(channel: string, message: PubSubMessage): Promise<void>;
  subscribe(channel: string, handler: (message: PubSubMessage) => void): Promise<void>;
  close(): Promise<void>;
}

/**
 * Normalizes REDIS_URL safely without logging credentials:
 * - Strips accidental surrounding quotes
 * - Extracts rediss?:// URI if pasted with CLI flags
 * - Automatically enables TLS when targeting Upstash (*.upstash.io) even if scheme was written as redis://
 */
export function normalizeRedisConnectionConfig(rawUrl: string): {
  url: string;
  tls?: RedisOptions['tls'];
} {
  let cleaned = rawUrl.trim().replace(/^['"]+|['"]+$/g, '');
  const uriMatch = cleaned.match(/rediss?:\/\/[^\s'"]+/i);
  if (uriMatch) {
    cleaned = uriMatch[0].replace(/[;,\\]+$/g, '');
  }

  try {
    const parsed = new URL(cleaned);
    const isUpstash = parsed.hostname.toLowerCase().endsWith('.upstash.io');
    if (isUpstash && parsed.protocol === 'redis:') {
      parsed.protocol = 'rediss:';
    }
    const usesTls = parsed.protocol === 'rediss:' || isUpstash;
    return {
      url: parsed.toString(),
      ...(usesTls ? { tls: { servername: parsed.hostname } } : {}),
    };
  } catch {
    return { url: cleaned };
  }
}

function isRedisAuthError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /WRONGPASS|NOAUTH|invalid username-password|invalid password/i.test(msg);
}

/**
 * Production Redis Pub/Sub adapter using ioredis.
 * Maintains dual clients (one for publishing, one for subscribing)
 * with TLS/Upstash support, keepalive pings, deferred ready-time subscription,
 * and automatic circuit-breaking on invalid credentials.
 */
export class RedisPubSubAdapter implements PubSubAdapter {
  private readonly pubClient: Redis;
  private readonly subClient: Redis;
  private readonly handlers = new Map<string, Set<(message: PubSubMessage) => void>>();
  private readonly subscribedChannels = new Set<string>();
  private readonly keepAliveTimer: NodeJS.Timeout;
  private _isReady = false;
  private isClosed = false;
  private authFailed = false;
  private lastErrorLogAt = 0;

  get isReady(): boolean {
    return this._isReady && !this.isClosed && !this.authFailed;
  }

  constructor(redisUrl: string, customOptions?: RedisOptions) {
    const { url, tls } = normalizeRedisConnectionConfig(redisUrl);

    const sharedOptions: RedisOptions = {
      lazyConnect: false,
      connectTimeout: 10_000,
      keepAlive: 15_000,
      family: 0,
      protocol: 2,
      maintNotifications: 'disabled',
      disableClientInfo: true,
      enableReadyCheck: false,
      retryStrategy: (times) => {
        if (this.authFailed || this.isClosed) return null;
        return Math.min(times * 500, 30_000);
      },
      ...(tls ? { tls } : {}),
      ...customOptions,
    };

    this.pubClient = new Redis(url, {
      ...sharedOptions,
      maxRetriesPerRequest: 1,
      enableOfflineQueue: false,
    });

    this.subClient = new Redis(url, {
      ...sharedOptions,
      maxRetriesPerRequest: null,
      enableOfflineQueue: true,
    });

    this.setupListeners();

    // Prevent managed cloud Redis (e.g. Upstash) from closing idle TCP sockets with ECONNRESET
    this.keepAliveTimer = setInterval(() => {
      if (this.isClosed || this.authFailed) return;
      if (this.pubClient.status === 'ready') {
        void this.pubClient.ping().catch(() => {});
      }
      if (this.subClient.status === 'ready') {
        void this.subClient.ping().catch(() => {});
      }
    }, 45_000);
    this.keepAliveTimer.unref?.();
  }

  private logThrottledWarn(prefix: string, err: unknown): void {
    if (this.authFailed || this.isClosed) return;
    const now = Date.now();
    if (now - this.lastErrorLogAt < 30_000) return;
    this.lastErrorLogAt = now;
    console.warn(prefix, err instanceof Error ? err.message : err);
  }

  private handleClientError(role: 'Publisher' | 'Subscriber', err: unknown): void {
    if (this.isClosed) return;
    if (isRedisAuthError(err)) {
      if (!this.authFailed) {
        this.authFailed = true;
        this._isReady = false;
        clearInterval(this.keepAliveTimer);
        console.log(
          '[krikbuzz-redis] Redis authentication rejected (WRONGPASS). Falling back cleanly to single-instance WebSocket mode; verify REDIS_URL credentials to enable multi-instance scaling.',
        );
        this.pubClient.disconnect(false);
        this.subClient.disconnect(false);
      }
      return;
    }
    this._isReady = false;
    this.logThrottledWarn(`[krikbuzz-redis] ${role} connection issue:`, err);
  }

  private async syncSubscriptions(): Promise<void> {
    if (this.isClosed || this.authFailed || this.subClient.status !== 'ready') return;
    for (const channel of this.handlers.keys()) {
      if (this.subscribedChannels.has(channel)) continue;
      try {
        await this.subClient.subscribe(channel);
        this.subscribedChannels.add(channel);
      } catch (err) {
        this.logThrottledWarn('[krikbuzz-redis] Subscribe deferred until reconnect:', err);
      }
    }
  }

  private setupListeners(): void {
    this.pubClient.on('ready', () => {
      if (this.authFailed || this.isClosed) return;
      this._isReady = true;
      console.log('[krikbuzz-redis] Publisher connected and ready.');
    });

    this.pubClient.on('close', () => {
      this._isReady = false;
    });

    this.subClient.on('ready', () => {
      if (this.authFailed || this.isClosed) return;
      this.subscribedChannels.clear();
      console.log('[krikbuzz-redis] Subscriber connected and ready.');
      void this.syncSubscriptions();
    });

    this.subClient.on('close', () => {
      this.subscribedChannels.clear();
    });

    this.pubClient.on('error', (err) => {
      this.handleClientError('Publisher', err);
    });

    this.subClient.on('error', (err) => {
      this.handleClientError('Subscriber', err);
    });

    this.subClient.on('message', (channel, raw) => {
      const channelHandlers = this.handlers.get(channel);
      if (!channelHandlers || channelHandlers.size === 0) return;

      try {
        const parsed = JSON.parse(raw) as PubSubMessage;
        if (!parsed || typeof parsed !== 'object' || !parsed.originInstanceId) return;
        for (const handler of channelHandlers) {
          try {
            handler(parsed);
          } catch (handlerErr) {
            console.error('[krikbuzz-redis] Error in pub/sub message handler:', handlerErr);
          }
        }
      } catch (parseErr) {
        console.warn('[krikbuzz-redis] Received malformed JSON from Redis channel:', channel, parseErr);
      }
    });
  }

  async publish(channel: string, message: PubSubMessage): Promise<void> {
    if (this.isClosed || this.authFailed) return;
    try {
      if (this.pubClient.status !== 'ready') {
        // Redis currently disconnected; skip gracefully so local operations never block or fail
        return;
      }
      const serialized = JSON.stringify(message);
      await this.pubClient.publish(channel, serialized);
    } catch (err) {
      this.logThrottledWarn('[krikbuzz-redis] Publish failed:', err);
    }
  }

  async subscribe(channel: string, handler: (message: PubSubMessage) => void): Promise<void> {
    if (this.isClosed || this.authFailed) return;
    let channelHandlers = this.handlers.get(channel);
    const isNewChannel = !channelHandlers;
    if (!channelHandlers) {
      channelHandlers = new Set();
      this.handlers.set(channel, channelHandlers);
    }
    channelHandlers.add(handler);

    if (isNewChannel && this.subClient.status === 'ready') {
      await this.syncSubscriptions();
    }
  }

  async waitUntilReady(timeoutMs = 10_000): Promise<void> {
    if (this.authFailed) {
      throw new Error('Redis authentication rejected (WRONGPASS).');
    }
    if (this.isClosed) {
      throw new Error('RedisPubSubAdapter is closed.');
    }
    if (this.pubClient.status === 'ready' && this.subClient.status === 'ready') {
      await this.syncSubscriptions();
      return;
    }

    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        cleanup();
        reject(new Error(`Timed out waiting ${timeoutMs}ms for Redis publisher/subscriber ready state.`));
      }, timeoutMs);

      const check = () => {
        if (this.authFailed) {
          cleanup();
          reject(new Error('Redis authentication rejected (WRONGPASS).'));
          return;
        }
        if (this.pubClient.status === 'ready' && this.subClient.status === 'ready') {
          cleanup();
          void this.syncSubscriptions().then(() => resolve(), reject);
        }
      };

      const onError = (err: unknown) => {
        if (this.authFailed) {
          cleanup();
          reject(err instanceof Error ? err : new Error(String(err)));
        }
      };

      const cleanup = () => {
        clearTimeout(timer);
        this.pubClient.off('ready', check);
        this.subClient.off('ready', check);
        this.pubClient.off('error', onError);
        this.subClient.off('error', onError);
      };

      this.pubClient.on('ready', check);
      this.subClient.on('ready', check);
      this.pubClient.on('error', onError);
      this.subClient.on('error', onError);
    });
  }

  async ping(): Promise<string> {
    await this.waitUntilReady();
    return this.pubClient.ping();
  }

  async close(): Promise<void> {
    if (this.isClosed) return;
    this.isClosed = true;
    this._isReady = false;
    clearInterval(this.keepAliveTimer);
    this.handlers.clear();
    this.subscribedChannels.clear();
    try {
      await Promise.all([
        this.pubClient.quit().catch(() => this.pubClient.disconnect()),
        this.subClient.quit().catch(() => this.subClient.disconnect()),
      ]);
    } catch {
      // Ignore disconnect errors during shutdown
    }
  }
}

/**
 * Shared in-memory event bus that emulates Redis Pub/Sub for multi-instance tests
 * or local environments without requiring a background Redis daemon.
 */
export class InMemoryPubSubBroker {
  private readonly subscribers = new Map<string, Set<(message: PubSubMessage) => void>>();

  publish(channel: string, message: PubSubMessage): void {
    const handlers = this.subscribers.get(channel);
    if (!handlers || handlers.size === 0) return;

    // Simulate real network serialization and asynchronous microtask delivery
    const cloned: PubSubMessage = JSON.parse(JSON.stringify(message));
    queueMicrotask(() => {
      for (const handler of handlers) {
        try {
          handler(cloned);
        } catch (err) {
          console.error('[inmemory-pubsub] Handler error:', err);
        }
      }
    });
  }

  subscribe(channel: string, handler: (message: PubSubMessage) => void): void {
    let handlers = this.subscribers.get(channel);
    if (!handlers) {
      handlers = new Set();
      this.subscribers.set(channel, handlers);
    }
    handlers.add(handler);
  }

  unsubscribe(channel: string, handler: (message: PubSubMessage) => void): void {
    const handlers = this.subscribers.get(channel);
    if (handlers) {
      handlers.delete(handler);
      if (handlers.size === 0) {
        this.subscribers.delete(channel);
      }
    }
  }

  clear(): void {
    this.subscribers.clear();
  }
}

/**
 * In-memory adapter backed by an InMemoryPubSubBroker.
 * Implements the exact PubSubAdapter interface.
 */
export class InMemoryPubSubAdapter implements PubSubAdapter {
  private readonly broker: InMemoryPubSubBroker;
  private readonly localHandlers = new Map<string, (message: PubSubMessage) => void>();
  private _isReady = true;

  get isReady(): boolean {
    return this._isReady;
  }

  constructor(broker: InMemoryPubSubBroker) {
    this.broker = broker;
  }

  async publish(channel: string, message: PubSubMessage): Promise<void> {
    if (!this._isReady) return;
    this.broker.publish(channel, message);
  }

  async subscribe(channel: string, handler: (message: PubSubMessage) => void): Promise<void> {
    if (!this._isReady) return;
    this.localHandlers.set(channel, handler);
    this.broker.subscribe(channel, handler);
  }

  async close(): Promise<void> {
    this._isReady = false;
    for (const [channel, handler] of this.localHandlers.entries()) {
      this.broker.unsubscribe(channel, handler);
    }
    this.localHandlers.clear();
  }
}

/**
 * Creates the appropriate PubSubAdapter based on environment configuration.
 * Returns null if Redis is not configured, maintaining single-instance mode.
 */
export function createPubSubAdapter(redisUrl?: string): PubSubAdapter | null {
  const url = redisUrl?.trim() || process.env.REDIS_URL?.trim();
  if (!url) {
    return null;
  }
  return new RedisPubSubAdapter(url);
}

export type RedisErrorType =
  | 'NONE'
  | 'MISSING'
  | 'PARSE_ERROR'
  | 'UNSUPPORTED_PROTOCOL'
  | 'WRONGPASS'
  | 'TLS_ERROR'
  | 'CONNECTION_ERROR'
  | 'TIMEOUT';

export interface RedisDiagnosticReport {
  urlPresent: boolean;
  parsed: boolean;
  protocol: string | null;
  protocolSupported: boolean;
  tlsEnabled: boolean;
  tlsMatchesProvider: boolean;
  pubConnected: boolean;
  subConnected: boolean;
  authSucceeded: boolean;
  pingSucceeded: boolean;
  errorType: RedisErrorType;
  sanitizedDetail: string;
  checkedAt: string;
}

/**
 * Safely diagnoses REDIS_URL configuration and connectivity without ever
 * returning or logging hostnames, usernames, passwords, tokens, or connection strings.
 */
export async function diagnoseRedisEnvironment(
  rawUrlOverride?: string,
  options?: { timeoutMs?: number },
): Promise<RedisDiagnosticReport> {
  const checkedAt = new Date().toISOString();
  const raw = (rawUrlOverride ?? process.env.REDIS_URL ?? '').trim();
  if (!raw) {
    return {
      urlPresent: false,
      parsed: false,
      protocol: null,
      protocolSupported: false,
      tlsEnabled: false,
      tlsMatchesProvider: false,
      pubConnected: false,
      subConnected: false,
      authSucceeded: false,
      pingSucceeded: false,
      errorType: 'MISSING',
      sanitizedDetail: 'REDIS_URL is not configured in environment.',
      checkedAt,
    };
  }

  let parsedUrl: URL;
  const normalized = normalizeRedisConnectionConfig(raw);
  try {
    parsedUrl = new URL(normalized.url);
  } catch {
    return {
      urlPresent: true,
      parsed: false,
      protocol: null,
      protocolSupported: false,
      tlsEnabled: false,
      tlsMatchesProvider: false,
      pubConnected: false,
      subConnected: false,
      authSucceeded: false,
      pingSucceeded: false,
      errorType: 'PARSE_ERROR',
      sanitizedDetail: 'REDIS_URL could not be parsed as a valid URL.',
      checkedAt,
    };
  }

  const protocol = parsedUrl.protocol.toLowerCase();
  const protocolSupported = protocol === 'redis:' || protocol === 'rediss:';
  const tlsEnabled = Boolean(normalized.tls) || protocol === 'rediss:';
  const isUpstash = parsedUrl.hostname.toLowerCase().endsWith('.upstash.io');
  const tlsMatchesProvider = !isUpstash || tlsEnabled;

  if (!protocolSupported) {
    return {
      urlPresent: true,
      parsed: true,
      protocol,
      protocolSupported: false,
      tlsEnabled,
      tlsMatchesProvider,
      pubConnected: false,
      subConnected: false,
      authSucceeded: false,
      pingSucceeded: false,
      errorType: 'UNSUPPORTED_PROTOCOL',
      sanitizedDetail: `Protocol "${protocol}" is not supported for Redis TCP/TLS Pub/Sub (expected redis: or rediss:).`,
      checkedAt,
    };
  }

  const timeoutMs = options?.timeoutMs ?? 6000;
  let pubClient: Redis | null = null;
  let subClient: Redis | null = null;
  let lastErrorMsg = '';
  let pubReady = false;
  let subReady = false;

  const clientOptions: RedisOptions = {
    lazyConnect: true,
    connectTimeout: timeoutMs,
    family: 0,
    protocol: 2,
    maintNotifications: 'disabled',
    disableClientInfo: true,
    enableReadyCheck: false,
    retryStrategy: () => null,
    ...(normalized.tls ? { tls: normalized.tls } : {}),
  };

  try {
    pubClient = new Redis(normalized.url, {
      ...clientOptions,
      maxRetriesPerRequest: 0,
      enableOfflineQueue: false,
    });
    subClient = new Redis(normalized.url, {
      ...clientOptions,
      maxRetriesPerRequest: 0,
      enableOfflineQueue: false,
    });

    pubClient.on('error', (err) => {
      if (!lastErrorMsg) lastErrorMsg = err.message;
    });
    subClient.on('error', (err) => {
      if (!lastErrorMsg) lastErrorMsg = err.message;
    });

    await Promise.all([pubClient.connect(), subClient.connect()]);
    pubReady = pubClient.status === 'ready' || pubClient.status === 'connect';
    subReady = subClient.status === 'ready' || subClient.status === 'connect';

    let pingTimer: NodeJS.Timeout | undefined;
    const pong = await Promise.race([
      pubClient.ping(),
      new Promise<string>((_, reject) => {
        pingTimer = setTimeout(() => reject(new Error('PING_TIMEOUT')), timeoutMs);
      }),
    ]).finally(() => {
      if (pingTimer) clearTimeout(pingTimer);
    });

    const probeChannel = `krikbuzz:diag:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`;
    await subClient.subscribe(probeChannel);
    await subClient.unsubscribe(probeChannel);

    const pingSucceeded = pong === 'PONG';
    return {
      urlPresent: true,
      parsed: true,
      protocol,
      protocolSupported: true,
      tlsEnabled,
      tlsMatchesProvider,
      pubConnected: pubReady,
      subConnected: subReady,
      authSucceeded: pingSucceeded,
      pingSucceeded,
      errorType: pingSucceeded ? 'NONE' : 'CONNECTION_ERROR',
      sanitizedDetail: pingSucceeded
        ? 'Publisher & subscriber authenticated and PING returned PONG.'
        : `Unexpected PING response.`,
      checkedAt,
    };
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : lastErrorMsg || String(err);
    const combined = `${rawMsg} ${lastErrorMsg}`;
    let errorType: RedisErrorType = 'CONNECTION_ERROR';
    let sanitizedDetail = 'Unable to connect or authenticate to Redis server.';

    if (/WRONGPASS|NOAUTH|invalid username-password|invalid password/i.test(combined)) {
      errorType = 'WRONGPASS';
      sanitizedDetail = 'Redis rejected authentication credentials (WRONGPASS / NOAUTH).';
    } else if (/TLS|SSL|CERT|ALPN|packet length/i.test(combined)) {
      errorType = 'TLS_ERROR';
      sanitizedDetail = 'TLS handshake failed with Redis server.';
    } else if (/TIMEOUT|ETIMEDOUT/i.test(combined)) {
      errorType = 'TIMEOUT';
      sanitizedDetail = 'Timed out connecting to Redis server.';
    }

    return {
      urlPresent: true,
      parsed: true,
      protocol,
      protocolSupported: true,
      tlsEnabled,
      tlsMatchesProvider,
      pubConnected: pubReady,
      subConnected: subReady,
      authSucceeded: false,
      pingSucceeded: false,
      errorType,
      sanitizedDetail,
      checkedAt,
    };
  } finally {
    await Promise.all([
      pubClient?.quit().catch(() => pubClient?.disconnect()),
      subClient?.quit().catch(() => subClient?.disconnect()),
    ]);
  }
}

