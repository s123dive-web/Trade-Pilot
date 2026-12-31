// D106: the owner's strategy "Shraddha 3 Stocks". A stock that has moved for 5 days breaks the high or the low of the day before.
import { formatRupees } from './money.ts';
import { CANDLE_MS, candleClose, fromIst, istDate, istTime } from './time.ts';
import type { Candle, Direction } from './types.ts';

export interface DayBreakRules {
  kind: 'day-break';
  id: string;
  name: string;
  /** Up or down by at least this much over so many market days. */
  momentum_days: number;
  momentum_pct: number;
  entry_from: string;
  entry_to: string;
  /** Whose low (buy) or high (sell) is the stop-loss: the day so far, or the day before. */
  stop_at: 'today' | 'yesterday';
  /** With a stop-loss further away than this there is no trade. */
  max_stop_pct: number;
  /** The target is this many times as far as the stop-loss. */
  reward: number;
}
export const dayBreakText = (r: DayBreakRules): string => `${r.id} momentum=${r.momentum_pct}%/${r.momentum_days}d entry=${r.entry_from}-${r.entry_to} stop=${r.stop_at}<=${r.max_stop_pct}% reward=${r.reward}`;

export interface DayBreak {
  /** Too few whole days before today, or a candle of today is missing. */
  why: 'days' | 'hole' | null;
  movePct: number | null;
  /** Which way the last days went, when they went far enough. */
  lean: Direction | null;
  high: number | null;
  low: number | null;
  /** The two prices a stop-loss can stand at: for a buy the low, for a sell the high. */
  stops: { low: number; high: number } | null;
  broke: { ts: number; close: number; direction: Direction } | null;
  signal: Direction | 'NONE';
}
export function dayBreak(candles: Candle[], r: DayBreakRules): DayBreak {
  const none: DayBreak = { why: 'days', movePct: null, lean: null, high: null, low: null, stops: null, broke: null, signal: 'NONE' };
  const last = candles.at(-1);
  if (!last) return none;
  const day = istDate(last.ts);
  const byDay = new Map<string, Candle[]>();
  for (const c of candles) byDay.set(istDate(c.ts), [...(byDay.get(istDate(c.ts)) ?? []), c]);
  const today = byDay.get(day)!;
  const before = [...byDay].filter(([d]) => d < day).map(([, list]) => list).slice(-r.momentum_days);
  if (before.length < r.momentum_days) return none;
  const yesterday = before.at(-1)!;
  const high = Math.max(...yesterday.map((c) => c.high));
  const low = Math.min(...yesterday.map((c) => c.low));
  const from = before[0]![0]!.open;
  const movePct = ((yesterday.at(-1)!.close - from) / from) * 100;
  const lean: Direction | null = movePct >= r.momentum_pct ? 'LONG' : movePct <= -r.momentum_pct ? 'SHORT' : null;
  const seen = { ...none, why: null, movePct, lean, high, low };
  const open = fromIst(day, '09:15');
  const held = r.stop_at === 'today' ? today : yesterday;
  if (!today.every((c, n) => c.ts === open + n * CANDLE_MS)) return { ...seen, why: 'hole' };
  const out = today.find((c) => c.close > high || c.close < low);
  if (!out) return seen;
  const direction: Direction = out.close > high ? 'LONG' : 'SHORT';
  const at = candleClose(out.ts);
  const inTime = at >= fromIst(day, r.entry_from) && at <= fromIst(day, r.entry_to);
  return { ...seen, stops: { low: Math.min(...held.map((c) => c.low)), high: Math.max(...held.map((c) => c.high)) }, broke: { ts: out.ts, close: out.close, direction }, signal: out === last && inTime && direction === lean ? direction : 'NONE' };
}

const pct = (v: number): string => `${v > 0 ? '+' : ''}${v.toFixed(1)}%`;
export function dayBreakSignalText(b: DayBreak, r: DayBreakRules, name: string): string {
  const up = b.signal === 'LONG';
  return `${b.signal} signal: ${name} moved ${pct(b.movePct!)} over ${r.momentum_days} days, and its candle of ${istTime(b.broke!.ts)} closed at ${formatRupees(b.broke!.close)}, ${up ? 'above yesterday\'s high' : 'below yesterday\'s low'} of ${formatRupees(up ? b.high! : b.low!)}.`;
}
/** One line for Today. */
export function dayBreakWaiting(b: DayBreak, r: DayBreakRules): string {
  if (b.why === 'days') return `needs ${r.momentum_days} whole days of candles before today, so no trade`;
  if (b.why === 'hole') return 'a candle of today is missing, so no new trade today';
  const moved = `${pct(b.movePct!)} in ${r.momentum_days} days`;
  if (!b.lean) return `${moved}, too little to trade`;
  if (b.signal !== 'NONE') return `${b.signal} signal on this candle, ${moved}`;
  if (b.broke) return `${moved}, yesterday's ${b.broke.direction === 'LONG' ? 'high' : 'low'} was broken at ${istTime(candleClose(b.broke.ts))}, one signal a day`;
  return `${moved}, waits for a close ${b.lean === 'LONG' ? `above ${formatRupees(b.high!)}` : `below ${formatRupees(b.low!)}`}`;
}
