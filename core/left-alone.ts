// O15 item 8: what a trade closed by the hourly profit check would have made without it. For the Results screen only.
import { VWAP_EXIT, leavesVwap } from './paper-tests.ts';
import { scan } from './signals.ts';
import { CANDLE_MS, istDate, istMsOfDay, MINUTE, parseHhmm } from './time.ts';
import type { Candle, Direction, SignalConfig } from './types.ts';

/** The way back from rulesOf(). null when the text is not a full set of rules. */
export function signalOf(rules: string | undefined): SignalConfig | null {
  const pairs = (rules ?? '').split(' ').map((p) => p.split('='));
  const cfg = Object.fromEntries(pairs.map(([k, v]) => [k, v?.includes(':') ? v : Number(v)]));
  const { square_off, entry_from, entry_to, ...numbers } = cfg;
  const times = [square_off, entry_from, entry_to].every((t) => typeof t === 'string');
  return times && Object.keys(numbers).length === 10 && Object.values(numbers).every((n) => Number.isFinite(n)) ? (cfg as unknown as SignalConfig) : null;
}

export interface Booked {
  day: string;
  direction: Direction;
  stopPaise: number;
  targetPaise: number | null;
  closedAt: number;
  rules?: string | undefined;
  test?: string | undefined;
}
/**
 * The price at which the stop-loss, the target, an opposite signal or 15:10 would have ended the trade, from 15-minute candles.
 * It is close, not exact: with stop-loss and target in one candle the stop-loss counts, and the candle of 15:10 counts with its close.
 * null: a candle is missing, or the day is not over yet.
 */
export function leftAlonePrice(p: Booked, candles: Candle[]): number | null {
  const cfg = signalOf(p.rules);
  if (!cfg) return null;
  const long = p.direction === 'LONG';
  const at = new Map(scan(candles, true, cfg).map((row, i) => [row.ts, { row, c: candles[i]! }]));
  const first = Math.floor(p.closedAt / CANDLE_MS) * CANDLE_MS;
  for (let ts = first; istDate(ts) === p.day; ts += CANDLE_MS) {
    const seen = at.get(ts);
    if (!seen) return null;
    const { row, c } = seen;
    if (long ? c.low <= p.stopPaise : c.high >= p.stopPaise) return ts === first ? p.stopPaise : long ? Math.min(c.open, p.stopPaise) : Math.max(c.open, p.stopPaise);
    if (p.targetPaise !== null && (long ? c.high >= p.targetPaise : c.low <= p.targetPaise)) return p.targetPaise;
    if (istMsOfDay(ts) + CANDLE_MS > parseHhmm(cfg.square_off) * MINUTE) return c.close;
    if (row.signal !== 'NONE' && row.signal !== p.direction) return c.close;
    if (p.test === VWAP_EXIT && leavesVwap({ kind: 'STOCK', test: p.test, direction: p.direction }, row.close / 100, row.vwap)) return c.close;
  }
  return null;
}
