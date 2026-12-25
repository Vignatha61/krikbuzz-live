import WebSocket from 'ws';

const TARGET_URL = process.env.WS_URL ?? 'ws://localhost:3000/ws?matchId=demo&since=0';
const CLIENT_COUNT = Number.parseInt(process.env.WS_CLIENTS ?? '50', 10) || 50;
const WAIT_MS = Number.parseInt(process.env.WS_WAIT_MS ?? '6000', 10) || 6000;

interface ClientStats {
  connected: boolean;
  balls: number;
  maxSeq: number;
  duplicates: number;
  outOfOrder: number;
  seen: Set<number>;
}

async function main() {
  console.log(`Connecting ${CLIENT_COUNT} concurrent WebSocket clients to ${TARGET_URL}...`);
  const startedAt = Date.now();
  const sockets: WebSocket[] = [];
  const stats: ClientStats[] = [];

  await Promise.all(
    Array.from({ length: CLIENT_COUNT }, (_, idx) => {
      return new Promise<void>((resolve) => {
        const entry: ClientStats = {
          connected: false,
          balls: 0,
          maxSeq: 0,
          duplicates: 0,
          outOfOrder: 0,
          seen: new Set<number>(),
        };
        stats[idx] = entry;

        const ws = new WebSocket(TARGET_URL);
        sockets.push(ws);

        ws.on('open', () => {
          entry.connected = true;
          resolve();
        });

        ws.on('message', (raw) => {
          try {
            const msg = JSON.parse(raw.toString()) as { type?: string; seq?: number };
            if (msg.type === 'ball' && typeof msg.seq === 'number') {
              entry.balls += 1;
              if (entry.seen.has(msg.seq)) {
                entry.duplicates += 1;
              } else {
                entry.seen.add(msg.seq);
              }
              if (msg.seq < entry.maxSeq) {
                entry.outOfOrder += 1;
              }
              entry.maxSeq = Math.max(entry.maxSeq, msg.seq);
            }
          } catch {
            // Ignore malformed messages
          }
        });

        ws.on('error', () => {
          resolve();
        });
      });
    }),
  );

  const connectMs = Date.now() - startedAt;
  const connectedCount = stats.filter((s) => s.connected).length;
  console.log(`Connected ${connectedCount}/${CLIENT_COUNT} clients in ${connectMs}ms. Listening for ${WAIT_MS}ms...`);

  await new Promise((resolve) => setTimeout(resolve, WAIT_MS));

  for (const ws of sockets) {
    ws.close();
  }

  const totalBalls = stats.reduce((sum, s) => sum + s.balls, 0);
  const totalDuplicates = stats.reduce((sum, s) => sum + s.duplicates, 0);
  const totalOutOfOrder = stats.reduce((sum, s) => sum + s.outOfOrder, 0);
  const maxSeqSeen = Math.max(0, ...stats.map((s) => s.maxSeq));

  console.log('--- WebSocket Load Test Summary ---');
  console.log(`Connected clients : ${connectedCount}/${CLIENT_COUNT}`);
  console.log(`Total ball frames : ${totalBalls}`);
  console.log(`Max seq received  : ${maxSeqSeen}`);
  console.log(`Duplicates        : ${totalDuplicates}`);
  console.log(`Out-of-order      : ${totalOutOfOrder}`);

  if (connectedCount < CLIENT_COUNT || totalDuplicates > 0 || totalOutOfOrder > 0) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error('Load test failed:', err);
  process.exit(1);
});
