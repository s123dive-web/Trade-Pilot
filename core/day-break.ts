// D109: the owner's strategy "Shraddha 3 Stocks". A stock that has moved for 5 days is past yesterday's high or low as the market opens.
import { formatRupees } from './money.ts';
import { fromIst, istDate } from './time.ts';
import type { Candle, Direction } from './types.ts';

export interface DayBreakRules {
  kind: 'day-break';
  id: string;
  name: string;
  /** Up or down by at least this much over so many market days. */
  momentum_days: number;
  momentum_pct: number;
  /** The price is looked at all the time from here to there. No candle of today is waited for. */
  entry_from: string;
  entry_to: string;
  /** From the price the entry was filled at. */
  stop_pct: number;
  target_pct: number;
  /** At most this much of the capital is lost at the stop-loss, also when the saved limit allows more (D114). */
  risk_pct?: number;
}
export const dayBreakText = (r: DayBreakRules): string => `${r.id} momentum=${r.momentum_pct}%/${r.momentum_days}d entry=${r.entry_from}-${r.entry_to} stop=${r.stop_pct}% target=${r.target_pct}%`;

/** What the days before `day` say. Candles of `day` itself are never read, so it is the same before and after the open. */
export interface DaysBefore {
  /** False: too few whole days, so nothing trades. */
  known: boolean;
  movePct: number;
  /** Which way the last days went, when they went far enough. */
  lean: Direction | null;
  high: number;
  low: number;
}
export function daysBefore(candles: Candle[], r: DayBreakRules, day: string): DaysBefore {
  const byDay = new Map<string, Candle[]>();
  for (const c of candles) {
    const d = istDate(c.ts);
    if (d >= day) continue;
    const list = byDay.get(d);
    if (list) list.push(c);
    else byDay.set(d, [c]);
  }
  const before = [...byDay.values()].slice(-r.momentum_days);
  if (before.length < r.momentum_days) return { known: false, movePct: 0, lean: null, high: 0, low: 0 };
  const yesterday = before.at(-1)!;
  const from = before[0]![0]!.open;
  const movePct = ((yesterday.at(-1)!.close - from) / from) * 100;
  return {
    known: true, movePct, lean: movePct >= r.momentum_pct ? 'LONG' : movePct <= -r.momentum_pct ? 'SHORT' : null,
    high: Math.max(...yesterday.map((c) => c.high)), low: Math.min(...yesterday.map((c) => c.low)),
  };
}
/** Yesterday's pivot lies between its low and high, so a price past one of them is always on the right side of it. */
export function openingBreak(b: DaysBefore, price: number): Direction | 'NONE' {
  if (b.lean === 'LONG' && price > b.high) return 'LONG';
  return b.lean === 'SHORT' && price < b.low ? 'SHORT' : 'NONE';
}

/** The first price past the level, when a minute that began inside it went there. Null when it did not (D117). */
export function breakInside(b: DaysBefore, bar: Candle, tickPaise: number): number | null {
  if (!b.lean || openingBreak(b, bar.open) !== 'NONE') return null;
  const up = b.lean === 'LONG';
  const price = up ? b.high + tickPaise : b.low - tickPaise;
  return (up ? bar.high >= price : bar.low <= price) ? price : null;
}

const pct = (v: number): string => `${v > 0 ? '+' : ''}${v.toFixed(1)}%`;
export function openingText(b: DaysBefore, r: DayBreakRules, name: string, price: number): string {
  const up = b.lean === 'LONG';
  return `${b.lean} signal: ${name} moved ${pct(b.movePct)} over ${r.momentum_days} days, and as the market opened its price of ${formatRupees(price)} was ${up ? 'above yesterday\'s high' : 'below yesterday\'s low'} of ${formatRupees(up ? b.high : b.low)}.`;
}
/** A candle that went past the level of the lean, so there was something to trade on. */
const went = (c: Candle, b: DaysBefore): boolean => (b.lean === 'LONG' ? c.high > b.high : b.lean === 'SHORT' && c.low < b.low);
const early = (candles: Candle[], r: DayBreakRules, day: string): Candle[] => candles.filter((c) => c.ts >= fromIst(day, r.entry_from) && c.ts < fromIst(day, r.entry_to));
/** After the opening: what a closed candle shows of a stock that gave no signal. Null when there was nothing to trade on. */
export function openingMissed(candles: Candle[], r: DayBreakRules, day: string, name: string): string | null {
  const b = daysBefore(candles, r, day);
  if (!early(candles, r, day).some((c) => went(c, b))) return null;
  const up = b.lean === 'LONG';
  return `${name} was ${up ? 'above yesterday\'s high' : 'below yesterday\'s low'} of ${formatRupees(up ? b.high : b.low)} between ${r.entry_from} and ${r.entry_to}, but ${r.name} made no trade`;
}
/** One line for Today. `candles`: with those of today, once there are any. done: whether the one signal of today has come, when that is known. */
export function dayBreakWaiting(candles: Candle[], r: DayBreakRules, day: string, done?: boolean): string {
  const b = daysBefore(candles, r, day);
  if (!b.known) return `needs ${r.momentum_days} whole days of candles before today, so no trade`;
  const moved = `${pct(b.movePct)} in ${r.momentum_days} days`;
  if (!b.lean) return `${moved}, too little to trade today`;
  const [up, wall] = [b.lean === 'LONG', formatRupees(b.lean === 'LONG' ? b.high : b.low)];
  if (done) return `${moved}, its one signal of today has come`;
  const first = early(candles, r, day);
  if (first.length === 0) return `${moved}, ${up ? 'buys above' : 'sells below'} ${wall} between ${r.entry_from} and ${r.entry_to}`;
  const passed = first.some((c) => went(c, b));
  return `${moved}, ${passed ? `was ${up ? 'above' : 'below'} ${wall} before ${r.entry_to}${done === false ? ', but no trade was made. Activity says why' : ', one signal a day'}` : `not ${up ? 'above' : 'below'} ${wall} by ${r.entry_to}, so no trade today`}`;
}
