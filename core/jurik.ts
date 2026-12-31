// D105: the owner's strategy "Shraddha 2 Jurik". The Jurik line and MACD (12, 26, 9) on 1-hour candles; a trade when both turn the same way.
import { formatRupees } from './money.ts';
import { CANDLE_MS, candleClose, fromIst, istDate, istTime } from './time.ts';
import type { Candle, Direction } from './types.ts';

export interface JurikRules {
  kind: 'jurik';
  id: string;
  name: string;
  indices: string[];
  /** The two settings of the line, as on the owner's chart. */
  length: number;
  phase: number;
  macd: [number, number, number];
  /** Market days of candles before today that the line and the averages start from. */
  warmup_days: number;
  entry_from: string;
  entry_to: string;
  /** Among how many of the nearest in-the-money options the one with the highest volume is looked for. */
  strikes: number;
  /** In points of the index. With them the stop-loss follows the best index price at this distance; without them it is the line itself (D113). */
  trail_points?: number;
  /** At most this much of the capital is lost at the stop-loss, also when the saved limit allows more (D114). */
  risk_pct?: number;
}
const HOUR_MS = 4 * CANDLE_MS;
/** With fewer the start of the line still shows in it. */
const FEWEST_HOURS = 100;

export const jurikText = (r: JurikRules): string => `${r.id} line=${r.length}/${r.phase} macd=${r.macd.join('/')} 1h entry=${r.entry_from}-${r.entry_to} strikes=${r.strikes}${r.trail_points === undefined ? '' : ` trail=${r.trail_points}`}`;

/** 1-hour candles from 9:15 on. The last one of a day, from 15:15, has 15 minutes, as on the chart. */
export function hourCandles(candles: Candle[]): Candle[] {
  const out: Candle[] = [];
  let day = '';
  let open = 0;
  for (const c of candles) {
    if (istDate(c.ts) !== day) {
      day = istDate(c.ts);
      open = fromIst(day, '09:15');
    }
    const ts = open + Math.floor((c.ts - open) / HOUR_MS) * HOUR_MS;
    const last = out.at(-1);
    if (last?.ts === ts) Object.assign(last, { high: Math.max(last.high, c.high), low: Math.min(last.low, c.low), close: c.close, volume: last.volume + c.volume });
    else out.push({ ...c, ts });
  }
  return out;
}

export interface HourRow {
  ts: number;
  close: number;
  line: number;
  /** The line is green: not under where it was 3 candles before. null: too early to say. */
  green: boolean | null;
  macd: number;
  macdSignal: number;
}
export function jurikRows(hours: Candle[], r: JurikRules): HourRow[] {
  const beta = (0.45 * (r.length - 1)) / (0.45 * (r.length - 1) + 2);
  const alpha = beta ** r.phase;
  const [fast, slow, smooth] = r.macd.map((n) => 2 / (n + 1)) as [number, number, number];
  const rows: HourRow[] = [];
  let [line, a, b, s] = [0, 0, 0, 0];
  hours.forEach(({ ts, close }, n) => {
    line = n === 0 ? close : (1 - alpha) * close + alpha * line;
    a = n === 0 ? close : a + (close - a) * fast;
    b = n === 0 ? close : b + (close - b) * slow;
    const macd = a - b;
    s = n === 0 ? macd : s + (macd - s) * smooth;
    rows.push({ ts, close, line, green: n < 3 ? null : line >= rows[n - 3]!.line, macd, macdSignal: s });
  });
  return rows;
}

export interface JurikCheck {
  /** Too few candles before today. */
  short: boolean;
  /** This 15-minute candle also ends a 1-hour candle. Only then anything can change. */
  hour: boolean;
  last: HourRow | null;
  signal: Direction | 'NONE';
}
const sideOf = (x: HourRow): Direction | null => (x.green === null || x.green !== x.macd > x.macdSignal || x.macd === x.macdSignal ? null : x.green ? 'LONG' : 'SHORT');

/** candles: completed 15-minute candles, oldest first, with no hole. */
export function jurikCheck(candles: Candle[], r: JurikRules): JurikCheck {
  const end = candles.at(-1);
  const hours = hourCandles(candles);
  // An hour that is still running has no close yet, so it is left out.
  const hour = end !== undefined && (candleClose(end.ts) - fromIst(istDate(end.ts), '09:15')) % HOUR_MS === 0;
  const rows = jurikRows(hour ? hours : hours.slice(0, -1), r);
  const last = rows.at(-1) ?? null;
  const short = rows.length < FEWEST_HOURS;
  if (!hour || short || !last) return { short, hour, last, signal: 'NONE' };
  const side = sideOf(last);
  const turned = side !== null && side !== sideOf(rows.at(-2)!);
  const right = side === 'LONG' ? last.close > last.line : last.close < last.line;
  const at = candleClose(end!.ts);
  const inTime = at >= fromIst(istDate(end!.ts), r.entry_from) && at <= fromIst(istDate(end!.ts), r.entry_to);
  return { short, hour, last, signal: turned && right && inTime ? side : 'NONE' };
}
/** The line or MACD has turned against a trade in this direction. */
export const jurikAgainst = (x: HourRow, direction: Direction): boolean => (direction === 'LONG') !== x.green || (direction === 'LONG') !== x.macd > x.macdSignal;

const points = (paise: number): string => formatRupees(Math.round(paise)).replace('₹', '');
export function jurikSignalText(c: JurikCheck, name: string): string {
  const { ts, close, line } = c.last!;
  const up = c.signal === 'LONG';
  return `${c.signal} signal: on the 1-hour candle of ${istTime(ts)} the Jurik line of ${name} is ${up ? 'green' : 'red'} and MACD is ${up ? 'above' : 'below'} its signal line. ${name} closed at ${points(close)}, ${up ? 'above' : 'below'} the line at ${points(line)}.`;
}
/** One line for Today. */
export function jurikWaiting(c: JurikCheck): string {
  if (c.short || !c.last) return 'not enough 1-hour candles yet, so no trade';
  const { green, macd, macdSignal, line } = c.last;
  const now = `Jurik line ${green ? 'green' : 'red'} at ${points(line)}, MACD ${macd > macdSignal ? 'above' : 'below'} its signal line`;
  return c.signal === 'NONE' ? `${now}, no new signal` : `${c.signal} signal, ${now}`;
}
