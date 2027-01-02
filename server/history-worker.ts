// O16: plays the saved past days in a thread of its own, so the app's prices, checks and screens never wait for it.
// It opens history.db and nothing else: the app's records and settings are not known here (S11).
import { parentPort, workerData } from 'node:worker_threads';
import { rulesOf } from '../core/live-gate.ts';
import { splits, summarise, type SplitTrade } from '../core/results.ts';
import type { Candle } from '../core/types.ts';
import { playHistory, type HistoryOutcome, type PastPrices } from '../engine/history-run.ts';
import type { EngineConfig, Position, RuleSet, Watch } from '../engine/types.ts';
import { loadStockCandles } from './config.ts';
import type { HistoryResult, HistoryRun, HistoryRunId, HistoryTrade, HistoryUsed } from './api-types.ts';
import { marketDays, windowDays } from './history-save.ts';
import { HistoryStore, type Step } from './history-store.ts';

export interface HistoryJobInput {
  path: string;
  used: HistoryUsed;
  /** Everything the sets do not say: gates, order rules, charges. */
  rest: Pick<EngineConfig, 'gates' | 'execution' | 'charges'>;
  now: number;
  /** First day of a longer run (D88). Without it: the last ten market days. */
  from?: string;
}
export type HistoryAnswer = { ok: true } | { ok: false; why: string };

function pricesOf(store: HistoryStore, used: HistoryUsed, from?: string): { prices: PastPrices; unknown: string[] } {
  const kept = new Map<string, Candle[] | null>();
  const read = (step: Step) => (id: string, day: string): Candle[] | null => {
    const key = `${step} ${day} ${id}`;
    if (!kept.has(key)) kept.set(key, store.bars(id, step, day));
    return kept.get(key)!;
  };
  const unknown: string[] = [];
  const watches: Watch[] = [];
  for (const [kind, names] of [['INDEX', used.watchlist.indices], ['STOCK', used.watchlist.stocks]] as const) {
    for (const underlying of names) {
      const instrument = store.named(underlying);
      if (instrument) watches.push({ underlying, kind, instrument });
      else unknown.push(underlying);
    }
  }
  const options = (day: string) => used.watchlist.indices.flatMap((name) => {
    const expiry = store.nearest(name, day);
    return expiry ? store.options(name, expiry) : [];
  });
  return { prices: { days: windowDays(store, from), known: marketDays(store, '15minute'), watches, minutes: read('minute'), quarters: read('15minute'), stockCandles: loadStockCandles(), options }, unknown };
}

function runOf(id: HistoryRunId, sets: RuleSet[], days: string[], out: HistoryOutcome): HistoryRun {
  const closed = out.positions.filter((p) => p.state === 'CLOSED').sort((a, b) => a.closedAt! - b.closedAt!);
  const setOf = (p: Position) => (sets.find((s) => rulesOf(s.signal) === p.rules)?.name ?? 'default') as HistoryTrade['set'];
  const trades: SplitTrade[] = closed.map((p) => ({
    closedAt: p.closedAt!, day: p.day, net: p.net!, gross: p.gross!, charges: p.charges!, underlying: p.underlying, kind: p.instrument.kind === 'OPTION' ? 'OPTION' : 'STOCK', reason: p.exitReason!,
  }));
  const { curve: _curve, ...results } = summarise(trades);
  return {
    ...results, id, kinds: splits(trades).kind,
    days: days.map((day) => {
      const own = trades.filter((t) => t.day === day);
      return { day, trades: own.length, net: own.reduce((n, t) => n + t.net, 0) };
    }),
    list: closed.map((p) => ({
      openedAt: p.openedAt!, closedAt: p.closedAt!, symbol: p.instrument.symbol, underlying: p.underlying, kind: p.instrument.kind === 'OPTION' ? 'OPTION' : 'STOCK', side: p.side, set: setOf(p),
      qty: p.filledQty, entry: p.entryPaise, exit: p.exitPaise!, net: p.net!, reason: p.exitReason!, note: p.exitReason === 'PROFIT_CHECK' ? (p.exitNote ?? null) : null,
    })),
  };
}

export async function runHistory({ path, used, rest, now, from }: HistoryJobInput): Promise<HistoryAnswer> {
  const started = performance.now();
  const store = new HistoryStore(path);
  try {
    const { prices, unknown } = pricesOf(store, used, from);
    if (prices.days.length === 0) return { ok: false, why: 'There are no saved prices yet.' };
    const byName = (name: string) => used.sets.filter((s) => s.name === name);
    // Tuned first, as PAPER does it side by side (D78).
    const [tuned, base] = [byName('tuned'), byName('default')];
    const plans: [HistoryRunId, RuleSet[]][] = [['default', base], ...(tuned.length > 0 ? [['tuned', tuned], ['both', [...tuned, ...base]]] as [HistoryRunId, RuleSet[]][] : [])];
    const runs: HistoryRun[] = [];
    let last: HistoryOutcome | null = null;
    for (const [id, sets] of plans) {
      const cfg: EngineConfig = { ...rest, signal: base[0]!.signal, limits: base[0]!.limits, tests: used.tests, profitCheck: used.profitCheck, riskRoom: used.riskRoom ?? false, sets };
      last = await playHistory({ prices, cfg, halfSpreadPct: used.halfSpreadPct });
      // A step that failed could hide a wrong number, so such a result is not shown.
      if (last.errors.length > 0) return { ok: false, why: `The simulation stopped: ${last.errors[0]}` };
      runs.push(runOf(id, sets, prices.days, last));
    }
    const noPrice = new Map<string, { underlying: string; day: string; signals: number }>();
    for (const row of last!.noPrice) {
      const key = `${row.day} ${row.underlying}`;
      const seen = noPrice.get(key) ?? { underlying: row.underlying!, day: row.day, signals: 0 };
      noPrice.set(key, { ...seen, signals: seen.signals + 1 });
    }
    const result: HistoryResult = {
      ranAt: now, days: prices.days, runs, noPrice: [...noPrice.values()], used, tookMs: Math.round(performance.now() - started),
      notChecked: [...last!.notChecked, ...unknown.flatMap((underlying) => prices.days.map((day) => ({ underlying, day })))],
    };
    store.setKv('result', result);
    return { ok: true };
  } finally {
    store.close();
  }
}

if (parentPort) {
  const port = parentPort;
  runHistory(workerData as HistoryJobInput).then((answer) => port.postMessage(answer), (err: unknown) => port.postMessage({ ok: false, why: `The simulation stopped: ${(err as Error).message}` } satisfies HistoryAnswer));
}
