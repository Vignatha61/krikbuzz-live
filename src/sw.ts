/// <reference lib="webworker" />
import { isPublicScorecardCacheable, isSensitiveRequest } from './lib/pwaPolicy.ts';

interface PrecacheEntry {
  url: string;
  revision?: string | null;
}

declare const self: ServiceWorkerGlobalScope & {
  __WB_MANIFEST?: Array<string | PrecacheEntry>;
};

const SHELL_CACHE = 'krikbuzz-shell-v1';
const SCORECARD_CACHE = 'krikbuzz-public-scorecards-v1';
const ASSET_CACHE = 'krikbuzz-assets-v1';
const EXPECTED_CACHES = new Set([SHELL_CACHE, SCORECARD_CACHE, ASSET_CACHE]);

function getManifestUrls(): string[] {
  const wbManifest = self.__WB_MANIFEST;
  const entries = Array.isArray(wbManifest) ? wbManifest : [];
  const urls = new Set<string>(['/', '/index.html', '/icon.svg', '/pwa-192x192.png', '/pwa-512x512.png']);
  for (const item of entries) {
    const raw = typeof item === 'string' ? item : item?.url;
    if (typeof raw === 'string' && raw.length > 0) {
      urls.add(raw.startsWith('/') ? raw : `/${raw}`);
    }
  }
  return [...urls];
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(SHELL_CACHE).then(async (cache) => {
      const urls = getManifestUrls();
      await Promise.allSettled(
        urls.map(async (u) => {
          try {
            const res = await fetch(u, { cache: 'no-cache' });
            if (res.ok) {
              await cache.put(u, res);
            }
          } catch {
            // Skip unreachable optional precache url during offline/dev install
          }
        }),
      );
    }),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys.map((key) => {
          if (!EXPECTED_CACHES.has(key)) {
            return caches.delete(key);
          }
          return Promise.resolve(false);
        }),
      );
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('message', (event) => {
  const data = event.data as { type?: string } | null;
  if (data && data.type === 'SKIP_WAITING') {
    void self.skipWaiting();
  }
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  let url: URL;
  try {
    url = new URL(req.url);
  } catch {
    return;
  }

  // Strictly ignore cross-origin requests except Google Fonts stylesheets
  if (url.origin !== self.location.origin) {
    return;
  }

  // Never intercept or cache auth, push, predictions, private chat, or Bearer requests
  if (isSensitiveRequest(url, req.headers)) {
    return;
  }

  // Public scorecards: Network-first, falling back cleanly to last cached public scorecard
  if (isPublicScorecardCacheable(url, req.method)) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(SCORECARD_CACHE);
        try {
          const networkRes = await fetch(req);
          if (networkRes.ok) {
            await cache.put(req, networkRes.clone());
          }
          return networkRes;
        } catch {
          const cached = await cache.match(req);
          if (cached) return cached;
          return new Response(
            JSON.stringify({ error: 'Offline and no cached scorecard available.' }),
            {
              status: 503,
              headers: { 'Content-Type': 'application/json' },
            },
          );
        }
      })(),
    );
    return;
  }

  // All other /api/* requests remain strict network-only
  if (url.pathname.startsWith('/api/')) {
    return;
  }

  // Navigation requests: Network-first with offline app shell fallback
  if (req.mode === 'navigate') {
    event.respondWith(
      (async () => {
        try {
          const networkRes = await fetch(req);
          if (networkRes.ok) {
            const shellCache = await caches.open(SHELL_CACHE);
            await shellCache.put('/index.html', networkRes.clone());
          }
          return networkRes;
        } catch {
          const shellCache = await caches.open(SHELL_CACHE);
          const fallback =
            (await shellCache.match('/index.html')) ??
            (await shellCache.match('/')) ??
            (await caches.match(req));
          if (fallback) return fallback;
          return new Response('Offline — Krikbuzz Live shell is unavailable.', {
            status: 503,
            headers: { 'Content-Type': 'text/plain; charset=utf-8' },
          });
        }
      })(),
    );
    return;
  }

  // Static bundled assets, manifests, and icons: Cache-first / stale-while-revalidate
  if (
    url.pathname.startsWith('/assets/') ||
    url.pathname.endsWith('.png') ||
    url.pathname.endsWith('.svg') ||
    url.pathname.endsWith('.webmanifest') ||
    url.pathname.endsWith('.css') ||
    url.pathname.endsWith('.js')
  ) {
    event.respondWith(
      (async () => {
        const assetCache = await caches.open(ASSET_CACHE);
        const cached =
          (await assetCache.match(req)) ?? (await caches.open(SHELL_CACHE).then((c) => c.match(req)));
        const fetchPromise = fetch(req)
          .then(async (res) => {
            if (res.ok) {
              await assetCache.put(req, res.clone());
            }
            return res;
          })
          .catch(() => null);

        if (cached) {
          void fetchPromise;
          return cached;
        }
        const live = await fetchPromise;
        return live ?? new Response('', { status: 504 });
      })(),
    );
  }
});

self.addEventListener('push', (event) => {
  let payload: {
    title?: string;
    body?: string;
    tag?: string;
    url?: string;
    matchId?: string;
  } = {};

  if (event.data) {
    try {
      payload = event.data.json() as typeof payload;
    } catch {
      payload = { body: event.data.text() };
    }
  }

  const title = payload.title?.trim() || 'Krikbuzz Live — Wicket Alert!';
  const body = payload.body?.trim() || 'A wicket has fallen in the live match.';
  const tag = payload.tag?.trim() || `wicket-${payload.matchId ?? 'live'}`;
  const rawUrl = payload.url?.trim() || '/';
  let safeUrl = '/';
  try {
    const parsed = new URL(rawUrl, self.location.origin);
    if (parsed.origin === self.location.origin) {
      safeUrl = parsed.pathname + parsed.search;
    }
  } catch {
    safeUrl = '/';
  }

  event.waitUntil(
    self.registration.showNotification(title, {
      body,
      icon: '/pwa-192x192.png',
      badge: '/pwa-192x192.png',
      tag,
      data: { url: safeUrl },
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const rawTarget = (event.notification.data as { url?: string } | undefined)?.url || '/';
  let targetUrl = self.location.origin + '/';
  try {
    const parsed = new URL(rawTarget, self.location.origin);
    if (parsed.origin === self.location.origin) {
      targetUrl = parsed.href;
    }
  } catch {
    targetUrl = self.location.origin + '/';
  }

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windowClients) => {
      for (const client of windowClients) {
        if ('focus' in client) {
          void client.focus();
          return;
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
      return undefined;
    }),
  );
});
