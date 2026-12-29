// Saves past prices for "Paper on historical data" (O16) with today's Zerodha login. It changes nothing in the app.
//   node --env-file=.env scripts/save-history.ts
// Prints counts only, never a key or a token (S7).
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { performance } from 'node:perf_hooks';
import { KiteApi } from '../brokers/kite/api.ts';
import { KiteHttp } from '../brokers/kite/http.ts';
import { KITE_SESSION_KEY } from '../server/db.ts';
import { readEnv } from '../server/env.ts';
import { HistoryStore } from '../server/history-store.ts';
import { saveHistory } from '../server/history-save.ts';
import { decrypt } from '../server/kite-session.ts';
import { hideInLogs, log } from '../server/log.ts';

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
const store = new HistoryStore(join(env.dataDir, 'history.db'));
const api = new KiteApi(new KiteHttp({ root: env.kiteApiRoot, apiKey: env.kiteApiKey, now: Date.now, steady: () => performance.now() }));
const past = JSON.parse(readFileSync(join(import.meta.dirname, '../config/past-expiries.json'), 'utf8')) as { nearest: Record<string, Record<string, string>> };
try {
  const r = await saveHistory({ api, token, store, watch, pastExpiries: past.nearest, now: Date.now, sleep: (ms) => new Promise((ok) => setTimeout(ok, ms)), say });
  for (const l of r.lost) say(`${l.underlying} ${l.day}: ${l.why}`);
  for (const f of r.failed) say(`Not read: ${f}`);
  for (const name of watch.indices) {
    for (const day of r.days) {
      const expiry = store.nearest(name, day);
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
