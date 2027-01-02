// O20: which stocks fit a rule on their daily closes. It is a list to look at. It never trades (S13).
import { daysBefore, type DayBreakRules } from './day-break.ts';
import { rsi } from './indicators.ts';
import { toPaise } from './money.ts';
import { DAY, istDate } from './time.ts';
import type { Candle } from './types.ts';

export const SCAN_TAGS = ['breakout_20d', 'bull_flag', 'reclaim_ma20', 'oversold', 'oversold_bounce', 'moved_5d_up', 'moved_5d_down'] as const;
export type ScanTag = (typeof SCAN_TAGS)[number];
/** Name and rule in words, for the screen. */
export const TAG_WORDS: Record<ScanTag, { name: string; rule: string }> = {
  breakout_20d: { name: '20-day breakout', rule: 'Closed above every close of the 20 days before' },
  bull_flag: { name: 'Bull flag', rule: 'Rose more than 10% in 10 days, then stayed within 5% for 5 days' },
  reclaim_ma20: { name: 'Back above the 20-day average', rule: 'Was below its 20-day average the day before, and closed above it' },
  oversold: { name: 'Oversold', rule: 'RSI(14) is under 30' },
  oversold_bounce: { name: 'Bounce after oversold', rule: 'RSI(14) was under 30 the day before, and it closed higher' },
  moved_5d_up: { name: 'Moved up over 5 days', rule: 'Rose over 5 days as far as Shraddha 3 asks for a buy' },
  moved_5d_down: { name: 'Moved down over 5 days', rule: 'Fell over 5 days as far as Shraddha 3 asks for a sell' },
};

export interface ScanConfig {
  min_price_rupees: number;
  min_volume: number;
  /** O21: from this move on a watched stock is called moving. */
  moving_pct: number;
  /** Calendar days of daily candles. */
  days_back: number;
}
/** null when a value is missing or wrong. Then there is no scan and no Moving tag (N6). */
export function checkScanConfig(raw: unknown): ScanConfig | null {
  const f = raw as Partial<ScanConfig> | null;
  const within = (v: unknown, low: number, high: number): v is number => typeof v === 'number' && v >= low && v <= high;
  if (!f || !within(f.min_price_rupees, 0, 1e6) || !within(f.min_volume, 0, 1e12) || !within(f.moving_pct, 0.1, 50) || !within(f.days_back, 50, 1000) || !Number.isInteger(f.days_back)) return null;
  return { min_price_rupees: f.min_price_rupees, min_volume: f.min_volume, moving_pct: f.moving_pct, days_back: f.days_back };
}

const LEAST_CLOSES = 30;
const mean = (list: number[]): number => list.reduce((a, b) => a + b, 0) / list.length;

export type ScanFigures = { scanned: true; tags: ScanTag[]; rsi: number; rsiPrev: number; high20: number; ma20: number; runPct: number; range5Pct: number } | { scanned: false; why: string };
/** Closes in paise, oldest first. */
export function scanCloses(c: number[]): ScanFigures {
  if (c.length < LEAST_CLOSES) return { scanned: false, why: `fewer than ${LEAST_CLOSES} closes` };
  const back = (n: number): number => c[c.length - n]!;
  const last = back(1);
  const high20 = Math.max(...c.slice(-21, -1));
  const ma20 = mean(c.slice(-20));
  const maPrev = mean(c.slice(-21, -1));
  const run = back(6) / back(16) - 1;
  const five = c.slice(-5);
  const range5 = (Math.max(...five) - Math.min(...five)) / last;
  const line = rsi(c, 14);
  const [now, prev] = [line.at(-1)!, line.at(-2)!];
  const tags: ScanTag[] = [];
  if (last > high20) tags.push('breakout_20d');
  if (run > 0.1 && range5 < 0.05) tags.push('bull_flag');
  if (back(2) < maPrev && last > ma20) tags.push('reclaim_ma20');
  if (now < 30) tags.push('oversold');
  if (prev < 30 && last > back(2)) tags.push('oversold_bounce');
  return { scanned: true, tags, rsi: now, rsiPrev: prev, high20, ma20, runPct: run * 100, range5Pct: range5 * 100 };
}
/** The first rule of Shraddha 3, worked out by the function that strategy uses itself. Daily candles, oldest first. */
export function movedTag(days: Candle[], r: DayBreakRules): ScanTag | null {
  const last = days.at(-1);
  if (!last) return null;
  const { lean } = daysBefore(days, r, istDate(last.ts + DAY));
  return lean === 'LONG' ? 'moved_5d_up' : lean === 'SHORT' ? 'moved_5d_down' : null;
}

export const isLiquid = (s: { close: number; volume: number }, cfg: ScanConfig): boolean => s.close >= toPaise(cfg.min_price_rupees) && s.volume >= cfg.min_volume;
/** The most rupees traded first, then by symbol. */
export const mostTraded = (a: { symbol: string; close: number; volume: number }, b: typeof a): number => b.close * b.volume - a.close * a.volume || (a.symbol < b.symbol ? -1 : a.symbol > b.symbol ? 1 : 0);

/** O21: how far a watched stock is from yesterday's last price, in percent, when that is enough to call it moving. Same comparison as O19 item 7. */
export function movingPct(price: number, ref: number, pct: number): number | null {
  const move = price - ref;
  return ref > 0 && Math.abs(move) * 100 * 1000 >= Math.round(pct * 1000) * ref ? (move / ref) * 100 : null;
}
