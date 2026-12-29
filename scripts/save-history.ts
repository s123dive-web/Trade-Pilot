// Saves past prices for "Paper on historical data" (O16) with today's Zerodha login. It changes nothing in the app.
//   node --env-file=.env scripts/save-history.ts
//   node --env-file=.env scripts/save-history.ts --days 180   a longer run (D88), in a file of its own: history-180.db
// Prints counts only, never a key or a token (S7).
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { DatabaseSync } from 'node:sqlite';
import { performance } from 'node:perf_hooks';
import { DAY, istDate } from '../core/time.ts';
import { KiteApi } from '../brokers/kite/api.ts';
import { KiteHttp } from '../brokers/kite/http.ts';
import { loadPastExpiries } from '../server/config.ts';
import { KITE_SESSION_KEY } from '../server/db.ts';
import { readEnv } from '../server/env.ts';
import { HistoryStore } from '../server/history-store.ts';
import { saveHistory } from '../server/history-save.ts';
import { decrypt } from '../server/kite-session.ts';
import { hideInLogs, log } from '../server/log.ts';

const asked = parseArgs({ options: { days: { type: 'string' } } }).values.days;
const span = asked === undefined ? null : Number(asked);
if (span !== null && !(Number.isInteger(span) && span >= 20 && span <= 365)) {
  console.error('--days must be a whole number from 20 to 365');
  process.exit(1);
}
const from = span === null ? undefined : istDate(Date.now() - span * DAY);
const env = readEnv(process.env);
const say = (text: string) => log('history', text);
// Read-only, so the running app's records cannot change.
const app = new DatabaseSync(join(env.dataDir, 'tradepilot.db'), { readOnly: true });
const kv = <T>(key: string): T | null => {
  const row = app.prepare('SELECT value FROM kv WHERE key = ?').get(key) as { value: string } | undefined;
  return row ? (JSON.parse(row.value) as T) : null;
};
const session = kv<{ sealed: string; expiresAt: number }>(KITE_SESSION_KEY);
const watch = kv<{ watchlist: { stocks: string[]; indices: string[] } }>('settings')?.watchlist;
app.close();
if (!session || session.expiresAt <= Date.now() || !env.kiteApiKey) {
  say('There is no Zerodha login that still works. Nothing was saved.');
  process.exit(1);
}
if (!watch) {
  say('The watchlist could not be read. Nothing was saved.');
  process.exit(1);
}
const token = decrypt(session.sealed, env.dataKey);
hideInLogs(token);
const store = new HistoryStore(join(env.dataDir, span === null ? 'history.db' : `history-${span}.db`));
const api = new KiteApi(new KiteHttp({ root: env.kiteApiRoot, apiKey: env.kiteApiKey, now: Date.now, steady: () => performance.now() }));
try {
  const r = await saveHistory({ api, token, store, watch, pastExpiries: loadPastExpiries(), ...(from ? { from } : {}), now: Date.now, sleep: (ms) => new Promise((ok) => setTimeout(ok, ms)), say });
  if (from) for (const name of watch.indices) say(`${name}: options lost on ${r.lost.filter((l) => l.underlying === name).length} of ${r.days.length} days`);
  else for (const l of r.lost) say(`${l.underlying} ${l.day}: ${l.why}`);
  for (const f of r.failed) say(`Not read: ${f}`);
  for (const name of watch.indices) {
    for (const day of r.days) {
      const expiry = store.nearest(name, day);
      if (from && r.lost.some((l) => l.underlying === name && l.day === day)) continue;
      const kept = expiry ? store.options(name, expiry).map((o) => store.bars(o.id, 'minute', day)).filter((b) => b !== null) : [];
      say(`${name} ${day}: expiry ${expiry ?? 'unknown'}, ${kept.length} options, ${kept.filter((b) => b.length === 0).length} without a trade, ${kept.reduce((n, b) => n + b.length, 0)} prices`);
    }
  }
  say(`Done. ${r.days.length} market days, ${r.failed.length} not read.`);
  process.exitCode = r.failed.length > 0 ? 2 : 0;
} catch (err) {
  log('history', 'Stopped', err);
  process.exitCode = 1;
} finally {
  store.close();
}
