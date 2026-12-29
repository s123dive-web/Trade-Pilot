// O15: the hourly profit check. It closes a few stock trades that are in profit and getting weak. Whether it helps is not known (D85).
import { ema, vwap } from './indicators.ts';
import { CANDLE_MS, istDate, istMsOfDay, MINUTE } from './time.ts';
import type { Candle, Direction } from './types.ts';

const HOUR = 60 * MINUTE;
const FIRST_HOUR = 10;
const LAST_HOUR = 15;
/** An app that starts later than this after the hour leaves that check out. */
const OPEN_FOR_MS = 5 * MINUTE;
/** How long the check waits for a candle or a price that is not there yet. */
export const WAIT_MS = 2 * MINUTE;
const MIN_AGE_MS = 15 * MINUTE;
const AVERAGE = 9;
const SIGNS_NEEDED = 2;

/** The full hour from 10:00 to 15:00 whose check is due at `now`, or null. */
export function dueHour(now: number): number | null {
  const past = istMsOfDay(now) % HOUR;
  const hour = Math.floor(istMsOfDay(now) / HOUR);
  return hour >= FIRST_HOUR && hour <= LAST_HOUR && past < OPEN_FOR_MS ? now - past : null;
}
export const oldEnough = (openedAt: number | null, hour: number): boolean => openedAt !== null && hour - openedAt >= MIN_AGE_MS;

/** Step 1: the profit is at least two thirds of what the trade risked at its stop-loss, and still a profit after charges. */
export function profitIsEnough(o: { direction: Direction; entryPaise: number; stopPct: number }, pricePaise: number, net: number): boolean {
  const gain = (o.direction === 'LONG' ? 1 : -1) * (pricePaise - o.entryPaise);
  return net > 0 && gain * 300 >= 2 * o.stopPct * o.entryPaise;
}

export interface Weakness {
  signs: string[];
  /** Share of the best profit given back, from 0. */
  gaveBack: number;
}
/** Step 2. Finished candles only, oldest first, ending at the check. A sign that cannot be worked out does not count. */
export function weakness(o: { direction: Direction; entryPaise: number; openedAt: number }, candles: Candle[]): Weakness {
  const last = candles.at(-1)!;
  const way = o.direction === 'LONG' ? 1 : -1;
  const gain = (paise: number) => way * (paise - o.entryPaise);
  // The candle the trade opened in counts with its close only: its high and low can be from before the trade.
  const best = Math.max(0, ...candles.filter((c) => c.ts + CANDLE_MS > o.openedAt).map((c) => gain(c.ts < o.openedAt ? c.close : way > 0 ? c.high : c.low)));
  const gaveBack = best > 0 ? Math.max(0, best - gain(last.close)) / best : 0;
  const wrongSide = (level: number | null) => level !== null && way * (last.close - level) < 0;
  const hourAgo = candles.find((c) => c.ts === last.ts - HOUR && istDate(c.ts) === istDate(last.ts));
  const side = way > 0 ? 'below' : 'above';
  const today = vwap(candles).at(-1) ?? null;
  const signs = [
    gaveBack >= 1 / 3 && `it gave back ${Math.round(gaveBack * 100)}% of its best profit`,
    hourAgo !== undefined && way * (last.close - hourAgo.close) < 0 && 'the last hour went against it',
    wrongSide(ema(candles.map((c) => c.close), AVERAGE).at(-1) ?? null) && `the price was ${side} its ${AVERAGE}-candle average`,
    wrongSide(today === null ? null : today * 100) && `the price was ${side} VWAP`,
  ].filter((x) => x !== false);
  return { signs, gaveBack };
}
export const isWeak = (w: Weakness): boolean => w.signs.length >= SIGNS_NEEDED;

/** Step 3: at most a third of the open trades, but one is always allowed. The weakest go first. */
export function weakestFew<T extends Weakness>(weak: T[], open: number): T[] {
  return [...weak].sort((a, b) => b.signs.length - a.signs.length || b.gaveBack - a.gaveBack).slice(0, Math.max(1, Math.floor(open / 3)));
}

/** "a", "a and b", "a, b and c". */
export const inWords = (list: string[]): string => (list.length < 2 ? list.join('') : `${list.slice(0, -1).join(', ')} and ${list.at(-1)}`);
