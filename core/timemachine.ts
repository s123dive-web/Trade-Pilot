// O22: replays the rest of a day many times from a stock's own past five-minute bars. It decides nothing (S13) and it is no forecast (S8).
import { computeCharges, grossPnl, type ChargesFile } from './costs.ts';
import { istMsOfDay, istTime, MINUTE, SESSION_OPEN } from './time.ts';
import type { Candle, Direction } from './types.ts';

export const REPLAYS = 10_000;
export const SEED = 19;
const WINDOW = 2;
/** The bar from 15:05 to 15:10. */
export const LAST = 70;
const SLOT = 5 * MINUTE;
const OPEN = SESSION_OPEN * MINUTE;
export const MOST_DAYS = 60;
export const LEAST_DAYS = 20;

/** [open, high, low, close] */
export type Bar = [number, number, number, number];
export interface DayBars {
  day: string;
  bars: (Bar | null)[];
}

/** One day of one-minute prices as 71 bars. A slot without any minute is null. */
export function fiveMinuteBars(minutes: Candle[]): (Bar | null)[] {
  const bars: (Bar | null)[] = Array.from({ length: LAST + 1 }, () => null);
  for (const m of minutes) {
    const i = Math.floor((istMsOfDay(m.ts) - OPEN) / SLOT);
    if (i < 0 || i > LAST) continue;
    const b = bars[i];
    bars[i] = b ? [b[0], Math.max(b[1], m.high), Math.min(b[2], m.low), m.close] : [m.open, m.high, m.low, m.close];
  }
  return bars;
}
/** The slot of a fill, or null outside 09:15 to 15:10. */
export function slotOf(ts: number): number | null {
  const i = Math.floor((istMsOfDay(ts) - OPEN) / SLOT);
  return i >= 0 && i <= LAST ? i : null;
}
/** Each slot's bars as shares of the close before them. Days: any order. */
export function poolOf(all: DayBars[], tradeDay: string): { days: number; pool: Bar[][] } {
  const full = all.filter((d) => d.day < tradeDay && d.bars.length === LAST + 1 && d.bars.every((b) => b !== null)).sort((a, b) => (a.day < b.day ? -1 : 1)).slice(-MOST_DAYS);
  const pool: Bar[][] = Array.from({ length: LAST + 1 }, () => []);
  for (const { bars } of full) {
    for (let i = 1; i <= LAST; i++) {
      const [b, before] = [bars[i]!, bars[i - 1]![3]];
      pool[i]!.push([b[0] / before, b[1] / before, b[2] / before, b[3] / before]);
    }
  }
  return { days: full.length, pool };
}

/** The generator that the answer key was made with. */
function mulberry32(seed: number): () => number {
  let a = seed | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface Trade {
  direction: Direction;
  entry: number;
  stop: number;
  target: number;
  /** The slot of the fill. */
  slot: number;
}
export interface Counts {
  target: number;
  stop: number;
  neither: number;
}
export type Replayed = Counts & { days: number; barsLeft: number; green: number; median: number; p5: number; p95: number; avgR: number; rAtTarget: number };

/** The counts, or why there is no figure. The order of the draws is fixed by the spec. */
export function replay(t: Trade, { days, pool }: ReturnType<typeof poolOf>, replays = REPLAYS, seed = SEED): { ok: true; r: Replayed } | { ok: false; days: number; why: string } {
  const no = (why: string) => ({ ok: false as const, days, why });
  if (days < LEAST_DAYS) return no(`it needs ${LEAST_DAYS} full days of prices, and has ${days}`);
  if (t.slot >= LAST) return no('no full five-minute bar is left before 15:10');
  const long = t.direction === 'LONG';
  const sign = long ? 1 : -1;
  const risk = (t.entry - t.stop) * sign;
  const reward = (t.target - t.entry) * sign;
  if (!(risk > 0) || !(reward > 0)) return no('it was filled beyond its stop-loss or its target');
  const rAtTarget = Math.round((reward / risk) * 10_000) / 10_000;
  const rand = mulberry32(seed);
  const n: Counts = { target: 0, stop: 0, neither: 0 };
  let [green, sumR] = [0, 0];
  const ends = new Float64Array(replays);
  for (let run = 0; run < replays; run++) {
    let p = t.entry;
    let outcome: 'target' | 'stop' | null = null;
    for (let i = t.slot + 1; i <= LAST; i++) {
      const j = Math.min(LAST, Math.max(1, i + (Math.floor(rand() * (2 * WINDOW + 1)) - WINDOW)));
      const bar = pool[j]![Math.floor(rand() * pool[j]!.length)]!;
      const [hi, lo] = [p * bar[1], p * bar[2]];
      if (outcome === null) {
        // A bar that holds both counts as the stop-loss.
        if (long ? lo <= t.stop : hi >= t.stop) outcome = 'stop';
        else if (long ? hi >= t.target : lo <= t.target) outcome = 'target';
      }
      p *= bar[3];
    }
    const won = (p - t.entry) * sign;
    n[outcome ?? 'neither']++;
    if (outcome === 'target' || (outcome === null && won > 0)) green++;
    sumR += outcome === 'target' ? rAtTarget : outcome === 'stop' ? -1 : won / risk;
    ends[run] = p;
  }
  ends.sort();
  const at = (q: number): number => ends[Math.min(replays - 1, Math.floor(q * replays))]!;
  return { ok: true, r: { ...n, days, barsLeft: LAST - t.slot, green, median: at(0.5), p5: at(0.05), p95: at(0.95), avgR: sumR / replays, rAtTarget } };
}

/** O22 item 7: the share of winners that covers losses and charges, or null when none does. */
export function evenShare(t: Pick<Trade, 'direction' | 'entry' | 'stop' | 'target'> & { qty: number }, charges: ChargesFile): number | null {
  const [open, close] = t.direction === 'LONG' ? (['BUY', 'SELL'] as const) : (['SELL', 'BUY'] as const);
  const net = (exit: number): number => {
    const orders = [{ side: open, qty: t.qty, pricePaise: t.entry }, { side: close, qty: t.qty, pricePaise: exit }];
    return grossPnl(orders) - computeCharges(orders, 'STOCK', 'NSE', charges).total;
  };
  const [win, loss] = [net(t.target), -net(t.stop)];
  return win > 0 ? loss / (win + loss) : null;
}

export type VerdictHead = 'NONE_DECIDED' | 'NO_BREAK_EVEN' | 'CLOSE_TO_BREAK_EVEN' | 'LEANS_TARGET' | 'LEANS_STOP' | 'STRONGLY_TARGET' | 'STRONGLY_STOP';
export const HEADS: Record<VerdictHead, string> = {
  NONE_DECIDED: 'No replay reached the target or the stop-loss by 15:10.',
  NO_BREAK_EVEN: 'At this size no share of winners covers the charges.',
  CLOSE_TO_BREAK_EVEN: 'Close to break-even.',
  LEANS_TARGET: 'Leans toward the target.', LEANS_STOP: 'Leans toward the stop-loss.',
  STRONGLY_TARGET: 'Strongly toward the target.', STRONGLY_STOP: 'Strongly toward the stop-loss.',
};
export function verdict(n: Counts, even: number | null): { head: VerdictHead; share: number | null; neitherNote: boolean } {
  const decided = n.target + n.stop;
  if (decided === 0) return { head: 'NONE_DECIDED', share: null, neitherNote: false };
  const share = n.target / decided;
  const neitherNote = n.neither / (decided + n.neither) > 0.4;
  if (even === null) return { head: 'NO_BREAK_EVEN', share, neitherNote };
  const d = share - even;
  const head = Math.abs(d) < 0.05 ? 'CLOSE_TO_BREAK_EVEN' : Math.abs(d) < 0.15 ? (d > 0 ? 'LEANS_TARGET' : 'LEANS_STOP') : d > 0 ? 'STRONGLY_TARGET' : 'STRONGLY_STOP';
  return { head, share, neitherNote };
}

export const NOT_A_FORECAST = 'Simulated from past prices. Not a forecast. It knows nothing of news, and it leaves out the opposite signal, the hourly profit check and the PAPER tests.';
export const ONLY_STOCKS = 'Not simulated: only stock trades with a target are.';
/** O22 item 9, word for word. */
export function replayText(symbol: string, slot: number, r: Counts & { days: number }, even: number | null): { head: string; text: string } {
  const v = verdict(r, even);
  const all = r.target + r.stop + r.neither;
  const one = (x: number): string => `${((x / all) * 100).toFixed(1)}%`;
  const from = istTime((slot + 1) * SLOT + OPEN - 330 * MINUTE);
  return {
    head: HEADS[v.head],
    text: [
      `${symbol}'s own last ${r.days} days, replayed ${all.toLocaleString('en-IN')} times from ${from} to 15:10 (seed ${SEED}). Target first ${one(r.target)}, stop-loss first ${one(r.stop)}, neither ${one(r.neither)}.`,
      ...(v.share === null ? [] : [`Of the replays that reached one of them, the target came first in ${Math.round(v.share * 100)}%.`]),
      ...(v.share === null || even === null ? [] : [`This trade needs ${Math.round(even * 100)}% to cover losses and charges.`]),
      ...(v.neitherNote ? ['Many replays reached neither. The price at 15:10 decides those.'] : []),
    ].join(' '),
  };
}
