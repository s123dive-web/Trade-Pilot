// D103: a named strategy of the owner. The first 15-minute candle that closes outside one early candle of the day is the signal.
import { formatRupees, toPaise } from './money.ts';
import { CANDLE_MS, candleClose, fromIst, istDate, istTime, parseHhmm } from './time.ts';
import type { Candle, Direction } from './types.ts';

export interface RangeRules {
  /** The other kinds of named strategy have one (core/named.ts). */
  kind?: undefined;
  id: string;
  name: string;
  indices: string[];
  /** Start and end of the candle whose high and low are watched, HH:MM. */
  range_from: string;
  range_to: string;
  /** A candle that closes later than this gives no signal. */
  entry_to: string;
  /** In points of the index, from its price when the trade is made. */
  stop_points: number;
  target_points: number;
  /** The stop-loss follows the best index price of the trade at this distance, and only ever in the trade's favour (D113). */
  trail_points?: number;
  /** At most this much of the capital is lost at the stop-loss, also when the saved limit allows more (D114). */
  risk_pct?: number;
}

/** Everything that makes the trades of two versions of a strategy different, as one text (D56). */
export const rangeText = (r: RangeRules): string => `${r.id} range=${r.range_from}-${r.range_to} entry_to=${r.entry_to} stop=${r.stop_points} target=${r.target_points}${r.trail_points === undefined ? '' : ` trail=${r.trail_points}`}`;

export interface Breakout {
  /** null until that candle has closed, or when a candle of today is missing. */
  high: number | null;
  low: number | null;
  /** The first candle of the day that closed outside, or null. */
  broke: { ts: number; close: number; direction: Direction } | null;
  /** A candle of today is missing, so the first break is not known and there is no signal. */
  hole: boolean;
  /** Only on the very candle that broke out: one signal a day. */
  signal: Direction | 'NONE';
}

/** candles: completed ones, oldest first. Equal to the high or low is not a break. */
export function breakout(candles: Candle[], r: RangeRules): Breakout {
  const none: Breakout = { high: null, low: null, broke: null, hole: false, signal: 'NONE' };
  const last = candles.at(-1);
  if (!last) return none;
  const start = fromIst(istDate(last.ts), r.range_from);
  const today = candles.filter((c) => c.ts >= start);
  // With a hole the first break of the day is not known.
  if (today.length === 0) return none;
  if (!today.every((c, n) => c.ts === start + n * CANDLE_MS)) return { ...none, hole: true };
  const { high, low } = today[0]!;
  const out = today.slice(1).find((c) => c.close > high || c.close < low);
  if (!out) return { high, low, broke: null, hole: false, signal: 'NONE' };
  const direction: Direction = out.close > high ? 'LONG' : 'SHORT';
  const inTime = candleClose(out.ts) <= fromIst(istDate(out.ts), r.entry_to);
  return { high, low, broke: { ts: out.ts, close: out.close, direction }, hole: false, signal: out === last && inTime ? direction : 'NONE' };
}

/** The index prices that end the trade. */
export function indexLevels(spotPaise: number, direction: Direction, r: RangeRules): { stop: number; target: number } {
  const sign = direction === 'LONG' ? 1 : -1;
  return { stop: spotPaise - sign * toPaise(r.stop_points), target: spotPaise + sign * toPaise(r.target_points) };
}
/** The stop-loss after this index price. It moves only in the trade's favour. */
export function trailed(l: { stop: number; trail?: number }, direction: Direction, spotPaise: number): number {
  if (l.trail === undefined) return l.stop;
  return direction === 'LONG' ? Math.max(l.stop, spotPaise - l.trail) : Math.min(l.stop, spotPaise + l.trail);
}
/** What an index price does to a trade with these levels. */
export function reached(l: { stop: number; target: number | null }, direction: Direction, spotPaise: number): 'STOP' | 'TARGET' | null {
  const up = direction === 'LONG';
  if (up ? spotPaise <= l.stop : spotPaise >= l.stop) return 'STOP';
  if (l.target === null) return null;
  return (up ? spotPaise >= l.target : spotPaise <= l.target) ? 'TARGET' : null;
}

const points = (paise: number): string => formatRupees(paise).replace('₹', '');
export function breakoutText(b: Breakout, r: RangeRules, name: string): string {
  const side = b.broke?.direction === 'LONG' ? `above ${points(b.high!)}, the high` : `below ${points(b.low!)}, the low`;
  return `${b.signal} signal: the ${name} candle of ${istTime(b.broke!.ts)} closed at ${points(b.broke!.close)}, ${side} of ${r.range_from} to ${r.range_to}.`;
}
export const levelsText = (name: string, l: { stop: number; target: number | null; trail?: number }): string =>
  l.target === null && l.trail !== undefined
    ? `It closes when ${name} reaches ${points(l.stop)} (stop-loss), or when the Jurik line or MACD turns. The stop-loss follows the best price of ${name}, ${l.trail / 100} points behind it. There is no target. The stop-loss price of the option above is a second line of defence.`
    : l.target === null
    ? `It closes when ${name} touches its Jurik line, now ${points(l.stop)}, or when the line or MACD turns. The line is read again every hour. There is no target. The stop-loss price of the option above is a second line of defence.`
    : `It closes when ${name} reaches ${points(l.stop)} (stop-loss) or ${points(l.target)} (target).${l.trail === undefined ? '' : ` The stop-loss follows the best price of ${name}, ${l.trail / 100} points behind it.`} The two option prices above are a second line of defence.`;

/** One line for Today. */
export function rangeWaiting(b: Breakout, r: RangeRules): string {
  if (b.hole) return 'a candle of today is missing, so no new trade today';
  if (b.high === null || b.low === null) return `waiting for the candle of ${r.range_from} to ${r.range_to}`;
  const range = `range ${points(b.low)} to ${points(b.high)}`;
  if (b.signal !== 'NONE') return `${b.signal} signal on this candle, ${range}`;
  return b.broke ? `${range} was broken at ${istTime(candleClose(b.broke.ts))}, one signal a day` : `${range}, not broken yet`;
}

/** Checks the file. A wrong value gives null, and then the strategy does not trade. */
export function checkRangeRules(raw: unknown): RangeRules | null {
  const f = raw as Partial<RangeRules> | null;
  const text = (v: unknown): v is string => typeof v === 'string' && v !== '';
  const above = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= 1000;
  if (!f || !text(f.id) || !text(f.name) || !above(f.stop_points) || !above(f.target_points) || (f.trail_points !== undefined && !above(f.trail_points)) || (f.risk_pct !== undefined && !(above(f.risk_pct) && f.risk_pct <= 100))) return null;
  if (!Array.isArray(f.indices) || f.indices.length === 0 || !f.indices.every((i) => ['NIFTY', 'BANKNIFTY', 'SENSEX'].includes(i))) return null;
  try {
    const [from, to, end] = [parseHhmm(String(f.range_from)), parseHhmm(String(f.range_to)), parseHhmm(String(f.entry_to))];
    if (from < 9 * 60 + 15 || (from - (9 * 60 + 15)) % 15 !== 0 || to !== from + 15 || end <= to || end > 15 * 60) return null;
  } catch {
    return null;
  }
  const { id, name, indices, range_from, range_to, entry_to, stop_points, target_points, trail_points, risk_pct } = f as RangeRules;
  return { id, name, indices, range_from, range_to, entry_to, stop_points, target_points, ...(trail_points === undefined ? {} : { trail_points }), ...(risk_pct === undefined ? {} : { risk_pct }) };
}
