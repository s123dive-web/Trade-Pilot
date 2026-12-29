// Plays a longer run (D88) from prices that scripts/save-history.ts --days saved, with the settings of the last run on Results.
//   node scripts/play-history.ts --prices data/history-180.db --settings data/history.db --from 2026-07-02 --out data/history-180
// It reads no login, no .env and none of the app's records. All results are simulated.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { istDate, istTime } from '../core/time.ts';
import type { HistoryResult } from '../server/api-types.ts';
import { loadCharges, loadStrategy } from '../server/config.ts';
import { HistoryStore } from '../server/history-store.ts';
import { runHistory } from '../server/history-worker.ts';

const text = { type: 'string' } as const;
const { prices, settings, from, out } = parseArgs({ options: { prices: text, settings: text, from: text, out: text } }).values;
if (!prices || !settings || !out || !from || !/^\d{4}-\d{2}-\d{2}$/.test(from)) {
  console.error('Needs --prices, --settings, --from YYYY-MM-DD and --out');
  process.exit(1);
}
const kept = <T>(path: string, read: (s: HistoryStore) => T): T => {
  const store = new HistoryStore(path);
  try {
    return read(store);
  } finally {
    store.close();
  }
};
const used = kept(settings, (s) => s.getKv<HistoryResult>('result'))?.used;
if (!used) {
  console.error('There is no result to take the settings from');
  process.exit(1);
}
const { gates, execution: all } = loadStrategy();
// PAPER's own number of order requests a day (D78).
const execution = { ...all, max_order_requests_per_day: all.paper_max_order_requests_per_day };
const answer = await runHistory({ path: prices, used, rest: { gates, execution, charges: loadCharges() }, now: Date.now(), from });
if (!answer.ok) {
  console.error(answer.why);
  process.exit(1);
}
const result = kept(prices, (s) => s.getKv<HistoryResult>('result'))!;
const rupees = (paise: number) => (paise / 100).toFixed(2);
mkdirSync(out, { recursive: true });
writeFileSync(join(out, 'result.json'), JSON.stringify(result));
const rows = result.runs.flatMap((r) => r.list.map((t) => [
  r.id, t.set, istDate(t.openedAt), istTime(t.openedAt), istTime(t.closedAt), t.underlying, t.symbol, t.kind, t.side, t.qty, rupees(t.entry), rupees(t.exit), rupees(t.net), t.reason,
].join(',')));
writeFileSync(join(out, 'trades.csv'), ['run,rules,day,opened,closed,name,contract,kind,side,qty,entry,exit,net_after_charges,why_closed', ...rows, ''].join('\n'));
console.log(`Simulated, not real: ${result.days.length} market days, ${result.days[0]} to ${result.days.at(-1)}, ${Math.round(result.tookMs / 1000)} s`);
for (const r of result.runs) console.log(`${r.id}: ${r.list.length} trades, net Rs ${rupees(r.days.reduce((n, d) => n + d.net, 0))}`);
