import { and, eq, inArray } from 'drizzle-orm';
import { sendNotification } from 'web-push';
import { z } from 'zod';
import { getDb } from '../db/index.ts';
import { pushSubscriptions } from '../db/schema.ts';
import type { BallDTO, MatchSummaryDTO } from '../shared/types.ts';

function isBlockedPushHost(hostname: string): boolean {
  const lower = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!lower) return true;
  if (lower === '169.254.169.254' || lower === 'metadata.google.internal') return true;
  if (/^10\.\d+\.\d+\.\d+$/.test(lower)) return true;
  if (/^192\.168\.\d+\.\d+$/.test(lower)) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\.\d+\.\d+$/.test(lower)) return true;
  if (/^0\.0\.0\.0$/.test(lower)) return true;
  return false;
}

export const pushSubscriptionSchema = z.object({
  endpoint: z
    .string()
    .trim()
    .min(12, 'Invalid push subscription endpoint.')
    .max(2048, 'Push subscription endpoint exceeds maximum length.')
    .refine((raw) => {
      if (/[\u0000-\u001F\u007F]/.test(raw)) return false;
      try {
        const parsed = new URL(raw);
        if (isBlockedPushHost(parsed.hostname)) return false;
        if (parsed.protocol === 'https:') return true;
        // Allow http://localhost or 127.0.0.1 only for local test harnesses
        if (
          parsed.protocol === 'http:' &&
          (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1') &&
          process.env.NODE_ENV !== 'production'
        ) {
          return true;
        }
        return false;
      } catch {
        return false;
      }
    }, 'Push subscription endpoint must be a valid public HTTPS URL.'),
  keys: z.object({
    p256dh: z
      .string()
      .trim()
      .min(16, 'Invalid p256dh key.')
      .max(512, 'p256dh key too long.')
      .regex(/^[A-Za-z0-9\-_=+]+$/, 'p256dh key must be base64/base64url encoded.'),
    auth: z
      .string()
      .trim()
      .min(8, 'Invalid auth secret.')
      .max(256, 'auth secret too long.')
      .regex(/^[A-Za-z0-9\-_=+]+$/, 'auth secret must be base64/base64url encoded.'),
  }),
});

export type PushSubscriptionPayload = z.infer<typeof pushSubscriptionSchema>;

export interface PushConfigStatus {
  configured: boolean;
  publicKey: string | null;
}

export interface UserPushStatus extends PushConfigStatus {
  subscribed: boolean;
  subscriptionCount: number;
}

export interface WicketNotificationPayload {
  type: 'wicket';
  title: string;
  body: string;
  matchId: string;
  seq: number;
  tag: string;
  url: string;
  timestamp: string;
}

export interface WicketPushSummary {
  triggered: boolean;
  deduplicated: boolean;
  configured: boolean;
  sent: number;
  expiredRemoved: number;
  failed: number;
}

export type PushSenderFn = (
  subscription: { endpoint: string; keys: { p256dh: string; auth: string } },
  payload: string,
  vapid: { subject: string; publicKey: string; privateKey: string },
) => Promise<void>;

let customPushSenderForTests: PushSenderFn | null = null;
const sentWicketKeys = new Set<string>();

export function setWebPushSenderForTests(sender: PushSenderFn | null): void {
  customPushSenderForTests = sender;
}

export function resetWicketPushDedupeForTests(): void {
  sentWicketKeys.clear();
}

function readVapidCredentials(): {
  configured: boolean;
  publicKey: string | null;
  privateKey: string | null;
  subject: string;
} {
  const publicKey = process.env.VAPID_PUBLIC_KEY?.trim() || null;
  const privateKey = process.env.VAPID_PRIVATE_KEY?.trim() || null;
  const subject = process.env.VAPID_SUBJECT?.trim() || 'mailto:alerts@krikbuzz.live';
  return {
    configured: Boolean(publicKey && privateKey),
    publicKey,
    privateKey,
    subject,
  };
}

export function getVapidPublicConfig(): PushConfigStatus {
  const creds = readVapidCredentials();
  return {
    configured: creds.configured,
    publicKey: creds.configured ? creds.publicKey : null,
  };
}

export async function savePushSubscription(
  userId: string,
  input: PushSubscriptionPayload,
  userAgent?: string | null,
): Promise<{ id: string; endpoint: string }> {
  const db = getDb();
  const safeUa = userAgent ? userAgent.slice(0, 240) : null;
  const now = new Date();

  const [saved] = await db
    .insert(pushSubscriptions)
    .values({
      userId,
      endpoint: input.endpoint,
      p256dh: input.keys.p256dh,
      auth: input.keys.auth,
      userAgent: safeUa,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: pushSubscriptions.endpoint,
      set: {
        userId,
        p256dh: input.keys.p256dh,
        auth: input.keys.auth,
        userAgent: safeUa,
        updatedAt: now,
      },
    })
    .returning({ id: pushSubscriptions.id, endpoint: pushSubscriptions.endpoint });

  return saved!;
}

export async function removePushSubscription(
  userId: string,
  endpoint?: string,
): Promise<number> {
  const db = getDb();
  const deleted = endpoint
    ? await db
        .delete(pushSubscriptions)
        .where(
          and(eq(pushSubscriptions.userId, userId), eq(pushSubscriptions.endpoint, endpoint)),
        )
        .returning({ id: pushSubscriptions.id })
    : await db
        .delete(pushSubscriptions)
        .where(eq(pushSubscriptions.userId, userId))
        .returning({ id: pushSubscriptions.id });

  return deleted.length;
}

export async function getUserPushStatus(userId: string): Promise<UserPushStatus> {
  const config = getVapidPublicConfig();
  const db = getDb();
  const rows = await db
    .select({ id: pushSubscriptions.id })
    .from(pushSubscriptions)
    .where(eq(pushSubscriptions.userId, userId));

  return {
    ...config,
    subscribed: rows.length > 0,
    subscriptionCount: rows.length,
  };
}

export function formatWicketNotificationPayload(
  ball: BallDTO,
  match: MatchSummaryDTO,
): WicketNotificationPayload {
  const wicketDetail = ball.wicketType ? ` (${ball.wicketType})` : '';
  return {
    type: 'wicket',
    title: `WICKET! ${match.battingTeam} ${ball.scoreAfter}/${ball.wicketsAfter} (${ball.oversAfter} ov)`,
    body: `${ball.batterName} out${wicketDetail} b ${ball.bowlerName} · ${match.teamAShort} vs ${match.teamBShort}`,
    matchId: ball.matchId,
    seq: ball.seq,
    tag: `wicket-${ball.matchId}-${ball.seq}`,
    url: `/?matchId=${encodeURIComponent(ball.matchId)}`,
    timestamp: ball.createdAt,
  };
}

function getPushStatusCode(err: unknown): number | undefined {
  if (!err || typeof err !== 'object') return undefined;
  const e = err as { statusCode?: unknown; status?: unknown };
  if (typeof e.statusCode === 'number') return e.statusCode;
  if (typeof e.status === 'number') return e.status;
  return undefined;
}

/**
 * Triggers Web Push notifications strictly for confirmed live wicket deliveries.
 * Deduplicates by matchId + seq, cleans up expired (404/410) subscriptions,
 * and isolates all push errors so match delivery & WebSocket fan-out are never affected.
 */
export async function sendWicketNotifications(
  ball: BallDTO,
  match: MatchSummaryDTO,
): Promise<WicketPushSummary> {
  if (!ball.isWicket) {
    return {
      triggered: false,
      deduplicated: false,
      configured: readVapidCredentials().configured,
      sent: 0,
      expiredRemoved: 0,
      failed: 0,
    };
  }

  const dedupeKey = `${ball.matchId}:${ball.seq}`;
  if (sentWicketKeys.has(dedupeKey)) {
    return {
      triggered: false,
      deduplicated: true,
      configured: readVapidCredentials().configured,
      sent: 0,
      expiredRemoved: 0,
      failed: 0,
    };
  }
  sentWicketKeys.add(dedupeKey);
  if (sentWicketKeys.size > 5000) {
    const oldest = sentWicketKeys.values().next().value;
    if (oldest) sentWicketKeys.delete(oldest);
  }

  const creds = readVapidCredentials();
  if (!creds.configured || !creds.publicKey || !creds.privateKey) {
    return {
      triggered: false,
      deduplicated: false,
      configured: false,
      sent: 0,
      expiredRemoved: 0,
      failed: 0,
    };
  }

  try {
    const db = getDb();
    const subs = await db.select().from(pushSubscriptions);
    if (subs.length === 0) {
      return {
        triggered: true,
        deduplicated: false,
        configured: true,
        sent: 0,
        expiredRemoved: 0,
        failed: 0,
      };
    }

    const payloadJson = JSON.stringify(formatWicketNotificationPayload(ball, match));
    const vapidDetails = {
      subject: creds.subject,
      publicKey: creds.publicKey,
      privateKey: creds.privateKey,
    };

    const sender: PushSenderFn =
      customPushSenderForTests ??
      (async (sub, payload, vapid) => {
        await sendNotification(sub, payload, {
          TTL: 60,
          vapidDetails: vapid,
        });
      });

    let sent = 0;
    let failed = 0;
    const expiredIds: string[] = [];

    await Promise.all(
      subs.map(async (row) => {
        try {
          await sender(
            {
              endpoint: row.endpoint,
              keys: { p256dh: row.p256dh, auth: row.auth },
            },
            payloadJson,
            vapidDetails,
          );
          sent += 1;
        } catch (err) {
          const statusCode = getPushStatusCode(err);
          if (statusCode === 404 || statusCode === 410) {
            expiredIds.push(row.id);
          } else {
            failed += 1;
          }
        }
      }),
    );

    if (expiredIds.length > 0) {
      await db.delete(pushSubscriptions).where(inArray(pushSubscriptions.id, expiredIds));
    }

    return {
      triggered: true,
      deduplicated: false,
      configured: true,
      sent,
      expiredRemoved: expiredIds.length,
      failed,
    };
  } catch (err) {
    console.warn(
      '[push] Wicket push dispatch isolated error:',
      err instanceof Error ? err.message : 'unknown',
    );
    return {
      triggered: true,
      deduplicated: false,
      configured: true,
      sent: 0,
      expiredRemoved: 0,
      failed: 1,
    };
  }
}
