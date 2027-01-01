// O17: what the engine and the screens ask of any named strategy of the owner, whichever kind it is.
import { dayBreakText, dayBreakWaiting, type DayBreakRules } from './day-break.ts';
import { jurikAgainst, jurikCheck, jurikSignalText, jurikText, jurikWaiting, type JurikRules } from './jurik.ts';
import { breakout, breakoutText, checkRangeRules, indexLevels, rangeText, rangeWaiting, type RangeRules } from './opening-range.ts';
import { toPaise } from './money.ts';
import { istDate, parseHhmm } from './time.ts';
import type { Candle, Direction } from './types.ts';

export type NamedRules = RangeRules | JurikRules | DayBreakRules;

/** Everything that makes the trades of two versions of a strategy different, as one text (D56). It starts with the id. */
export const namedText = (r: NamedRules): string => `${r.kind === 'jurik' ? jurikText(r) : r.kind === 'day-break' ? dayBreakText(r) : rangeText(r)}${r.risk_pct === undefined ? '' : ` risk=${r.risk_pct}`}`;
/** What a trade may lose at its stop-loss, in % of the capital: the saved limit, or less when the strategy says so (D114). */
export const riskPct = (r: NamedRules | undefined, saved: number): number => Math.min(saved, r?.risk_pct ?? saved);
export const entryWindow = (r: NamedRules): { entry_from: string; entry_to: string } => ({ entry_from: r.kind === undefined ? r.range_to : r.entry_from, entry_to: r.entry_to });
/** Market days of candles it needs before today. */
export const warmupOf = (r: NamedRules): number => (r.kind === 'jurik' ? r.warmup_days : r.kind === 'day-break' ? r.momentum_days : 0);
/** It trades on the live price as the market opens, so the days before must be there by then. */
export const opensWith = (r: NamedRules): boolean => r.kind === 'day-break';
export const covers = (r: NamedRules, w: { kind: 'STOCK' | 'INDEX'; underlying: string }): boolean => (r.kind === 'day-break' ? w.kind === 'STOCK' : w.kind === 'INDEX' && r.indices.includes(w.underlying));

/** What it trades and how a trade ends, in one line for Settings. */
export function inShort(r: NamedRules): string {
  return `${rulesInShort(r)}${r.risk_pct === undefined ? '' : ` Risk at most ${r.risk_pct}% of the capital a trade.`}`;
}
function rulesInShort(r: NamedRules): string {
  if (r.kind === 'jurik') return `${r.indices.join(' and ')} only, on 1-hour candles. ${r.trail_points === undefined ? 'Stop-loss at the Jurik line' : `Stop-loss ${r.trail_points} points and it follows the price`}, no target.`;
  if (r.kind === 'day-break') return `Stocks only, as the market opens (${r.entry_from} to ${r.entry_to}). Stop-loss ${r.stop_pct}%, target ${r.target_pct}%.`;
  return `${r.indices.join(' and ')} only. Stop-loss ${r.stop_points} points${r.trail_points === undefined ? '' : ' and it follows the price'}, target ${r.target_points} points.`;
}

export interface NamedCheck {
  signal: Direction | 'NONE';
  /** Why, when there is a signal. */
  text: string;
  /** One line for Today. */
  waiting: string;
  /** Prices of the watched name that end the trade, from its price now. target null: none. */
  levels: (now: number, direction: Direction) => { stop: number; target: number | null; trail?: number };
  /** What a trade that is open has to do now. */
  follow: (direction: Direction) => 'CLOSE' | { stop: number } | null;
}
/** day: today, for a strategy that already has something to say before the first candle of the day. done: its signal of today has come, for one that trades at the open. */
export function checkNamed(candles: Candle[], r: NamedRules, name: string, day = candles.length > 0 ? istDate(candles.at(-1)!.ts) : '', done?: boolean): NamedCheck {
  if (r.kind === 'jurik') {
    const c = jurikCheck(candles, r);
    const line = Math.round(c.last?.line ?? 0);
    const away = r.trail_points === undefined ? null : toPaise(r.trail_points);
    return {
      signal: c.signal, text: c.signal === 'NONE' ? '' : jurikSignalText(c, name), waiting: jurikWaiting(c),
      levels: (now, direction) => (away === null ? { stop: line, target: null } : { stop: now - (direction === 'LONG' ? away : -away), target: null, trail: away }),
      follow: (direction) => (!c.hour || c.short || !c.last ? null : jurikAgainst(c.last, direction) ? 'CLOSE' : away === null ? { stop: line } : null),
    };
  }
  if (r.kind === 'day-break') {
    // It trades on the price itself as the market opens (Engine.onOpening), never on a closed candle.
    return { signal: 'NONE', text: '', waiting: dayBreakWaiting(candles, r, day, done), levels: (now) => ({ stop: now, target: null }), follow: () => null };
  }
  const last = candles.at(-1);
  const b = breakout(last ? candles.filter((c) => istDate(c.ts) === istDate(last.ts)) : [], r);
  return { signal: b.signal, text: b.signal === 'NONE' ? '' : breakoutText(b, r, name), waiting: rangeWaiting(b, r), levels: (now, direction) => ({ ...indexLevels(now, direction, r), ...(r.trail_points === undefined ? {} : { trail: toPaise(r.trail_points) }) }), follow: () => null };
}

/** Checks a file. A wrong value gives null, and then the strategy does not trade. */
export function checkNamedRules(raw: unknown): NamedRules | null {
  const f = raw as Record<string, unknown> | null;
  if (!f || f['kind'] === undefined) return checkRangeRules(raw);
  const text = (k: string) => typeof f[k] === 'string' && f[k] !== '';
  const within = (v: unknown, low: number, high: number): v is number => typeof v === 'number' && v >= low && v <= high;
  const whole = (v: unknown, low: number, high: number) => Number.isInteger(v) && within(v, low, high);
  if (!text('id') || !text('name')) return null;
  try {
    const [from, to] = [parseHhmm(String(f['entry_from'])), parseHhmm(String(f['entry_to']))];
    if (from < 9 * 60 + (f['kind'] === 'day-break' ? 15 : 30) || to <= from || to > (f['kind'] === 'day-break' ? 9 * 60 + 30 : 15 * 60)) return null;
  } catch {
    return null;
  }
  if (f['risk_pct'] !== undefined && !within(f['risk_pct'], 0.1, 100)) return null;
  const risk = f['risk_pct'] === undefined ? [] : ['risk_pct' as const];
  const pick = <T>(...keys: (keyof T & string)[]): T => Object.fromEntries(keys.map((k) => [k, f[k]])) as T;
  if (f['kind'] === 'jurik') {
    const { indices, macd } = f;
    if (!Array.isArray(indices) || indices.length === 0 || !indices.every((i) => ['NIFTY', 'BANKNIFTY', 'SENSEX'].includes(i))) return null;
    if (!Array.isArray(macd) || macd.length !== 3 || !macd.every((n) => whole(n, 2, 100)) || macd[0] >= macd[1]) return null;
    if (!whole(f['length'], 2, 100) || !within(f['phase'], 0.01, 10) || !whole(f['warmup_days'], 15, 60) || !whole(f['strikes'], 1, 50)) return null;
    if (f['trail_points'] !== undefined && !within(f['trail_points'], 1, 1000)) return null;
    return pick<JurikRules>('kind', 'id', 'name', 'indices', 'length', 'phase', 'macd', 'warmup_days', 'entry_from', 'entry_to', 'strikes', ...(f['trail_points'] === undefined ? [] : ['trail_points' as const]), ...risk);
  }
  if (f['kind'] === 'day-break') {
    if (!whole(f['momentum_days'], 1, 20) || !within(f['momentum_pct'], 0.1, 50) || !within(f['stop_pct'], 0.1, 5) || !within(f['target_pct'], 0.1, 20)) return null;
    return pick<DayBreakRules>('kind', 'id', 'name', 'momentum_days', 'momentum_pct', 'entry_from', 'entry_to', 'stop_pct', 'target_pct', ...risk);
  }
  return null;
}
