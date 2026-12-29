// Saves past prices from Zerodha for "Paper on historical data" (O16). Reads only: it knows no order function.
import { toPaise } from '../core/money.ts';
import { DAY, dayWords, isSessionOpen, istDate, istMsOfDay, MINUTE, SESSION_CLOSE } from '../core/time.ts';
import type { Candle, Instrument } from '../core/types.ts';
import { KiteError, type KiteApi, type RawCandle } from '../brokers/kite/api.ts';
import { INDEX_ROWS, readInstruments } from '../brokers/kite/instruments.ts';
import type { HistoryStore, Step } from './history-store.ts';

/** How many market days the section covers. */
export const WINDOW_DAYS = 10;
/** Ten market days and holidays, and before them five more for the indicators. */
const DAYS_BACK = 35;
/** A whole market day in one-minute and in 15-minute prices. */
export const PER_DAY: Record<Step, number> = { minute: 375, '15minute': 25 };
/** Strikes kept beyond the lowest and highest index price of the day. */
const SPARE_STRIKES = 2;
const TRIES = 4;
/** Prices of today are whole a little after the close. */
const SETTLED = (SESSION_CLOSE + 10) * MINUTE;

export interface SaveDeps {
  api: Pick<KiteApi, 'candles' | 'instruments'>;
  token: string;
  store: HistoryStore;
  watch: { stocks: string[]; indices: string[] };
  pastExpiries: Record<string, Record<string, string>>;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  say: (text: string) => void;
  /** True when the app is closing. */
  stop?: () => boolean;
}
export interface SaveReport {
  days: string[];
  /** Index days whose options are not in Zerodha's list any more. */
  lost: { underlying: string; day: string; why: string }[];
  /** What could not be read this time. */
  failed: string[];
}

/** Always saved, also when it is not watched: a day with its full set of prices was a whole market day. */
const CALENDAR = 'NIFTY';
/** Whole market days that are saved, oldest first. */
export function marketDays(store: HistoryStore, step: Step): string[] {
  const index = store.named(CALENDAR);
  return index ? store.days(index.id, step).filter((d) => d.count === PER_DAY[step]).map((d) => d.day) : [];
}
export const windowDays = (store: HistoryStore): string[] => marketDays(store, 'minute').slice(-WINDOW_DAYS);
const readable = (raw: RawCandle[]): Candle[] =>
  raw
    .map(([at, open, high, low, close, volume]) => ({ ts: Date.parse(at), open: toPaise(open), high: toPaise(high), low: toPaise(low), close: toPaise(close), volume }))
    .filter((c) => isSessionOpen(c.ts) && c.low > 0 && c.high >= Math.max(c.open, c.close) && c.low <= Math.min(c.open, c.close));

export async function saveHistory(d: SaveDeps): Promise<SaveReport> {
  const report: SaveReport = { days: [], lost: [], failed: [] };
  const today = istDate(d.now());
  const last = istMsOfDay(d.now()) >= SETTLED ? today : istDate(d.now() - DAY);
  const first = istDate(d.now() - DAYS_BACK * DAY);

  const patient = async <T>(what: () => Promise<T>): Promise<T> => {
    for (let n = 1; ; n++) {
      try {
        return await what();
      } catch (err) {
        if (n === TRIES || !(err instanceof KiteError) || !['RATE', 'NETWORK'].includes(err.kind)) throw err;
        await d.sleep(n * 2000);
      }
    }
  };
  /** Reads one instrument in one request and saves each day apart. A day without a trade in an option is saved as empty. */
  const read = async (i: Instrument, step: Step, from: string, to: string, asked: string[]): Promise<void> => {
    if (d.stop?.()) throw new Error('stopped');
    if (asked.length > 0 && asked.every((day) => d.store.bars(i.id, step, day) !== null)) return;
    try {
      const all = readable(await patient(() => d.api.candles(i.token, `${from} 09:15:00`, `${to} 15:30:00`, d.token, step)));
      const byDay = new Map<string, Candle[]>(asked.map((day) => [day, []]));
      for (const c of all) byDay.set(istDate(c.ts), [...(byDay.get(istDate(c.ts)) ?? []), c]);
      // A stock or an index trades every minute, so an empty day of one is not an answer yet.
      for (const [day, bars] of byDay) if (bars.length > 0 || i.kind === 'OPTION') d.store.saveBars(i.id, step, day, bars);
    } catch (err) {
      if (err instanceof KiteError && err.kind === 'TOKEN') throw err;
      report.failed.push(`${i.symbol}: ${err instanceof Error ? err.message : 'not readable'}`);
    }
  };

  const exchanges = [...new Set(['NSE', ...d.watch.indices.flatMap((name) => [INDEX_ROWS[name]!.exchange, INDEX_ROWS[name]!.options])])];
  const lists: string[] = [];
  for (const e of exchanges) lists.push(await patient(() => d.api.instruments(e, d.token)));
  const book = readInstruments(lists, { stocks: d.watch.stocks, indices: [...new Set([CALENDAR, ...d.watch.indices])] });
  for (const [name, days] of Object.entries(d.pastExpiries)) for (const [day, expiry] of Object.entries(days)) d.store.saveNearest(name, day, expiry);
  d.store.saveContracts([...book.stocks.values(), ...book.indices.values()]);
  const expiriesOf = (name: string): string[] => [...new Set(book.options.filter((o) => o.underlying === name).map((o) => o.expiry!))].sort();
  for (const name of d.watch.indices) {
    if (book.broken.has(name)) continue;
    const near = expiriesOf(name).filter((e) => e >= first).slice(0, 3);
    d.store.saveContracts(book.options.filter((o) => o.underlying === name && near.includes(o.expiry!)));
    const next = near.find((e) => e > today);
    if (next) d.store.saveNearest(name, today, next);
  }
  d.say(`Instruments: ${book.stocks.size} stocks, ${book.indices.size} indices, ${book.options.length} options`);

  for (const i of book.indices.values()) {
    await read(i, 'minute', first, last, [last]);
    await read(i, '15minute', first, last, [last]);
  }
  report.days = windowDays(d.store);
  d.say(`Market days: ${report.days.join(', ')}`);

  // Options first: they are the prices that disappear.
  for (const name of d.watch.indices) {
    const index = book.indices.get(name);
    if (!index) {
      report.failed.push(`${name}: not in Zerodha's list`);
      continue;
    }
    const wanted = new Map<string, { contract: Instrument; days: string[] }>();
    for (const day of report.days) {
      const lost = (why: string) => report.lost.push({ underlying: name, day, why });
      const expiry = d.store.nearest(name, day);
      if (!expiry) {
        lost('its nearest expiry is not known');
        continue;
      }
      const chain = d.store.options(name, expiry);
      const bars = d.store.bars(index.id, 'minute', day);
      if (!bars || bars.length === 0) {
        lost('there are no index prices');
        continue;
      }
      if (chain.length === 0) {
        lost(`the options of ${dayWords(expiry)} are not in Zerodha's list any more`);
        continue;
      }
      const strikes = [...new Set(chain.map((o) => o.strikePaise!))].sort((a, b) => a - b);
      const [low, high] = [Math.min(...bars.map((b) => b.low)), Math.max(...bars.map((b) => b.high))];
      const from = strikes.findLastIndex((s) => s <= low);
      const to = strikes.findIndex((s) => s >= high);
      const keep = new Set(strikes.slice(Math.max(0, from - SPARE_STRIKES), (to < 0 ? strikes.length : to) + SPARE_STRIKES + 1));
      for (const o of chain) {
        if (!keep.has(o.strikePaise!)) continue;
        const w = wanted.get(o.id) ?? { contract: o, days: [] };
        w.days.push(day);
        wanted.set(o.id, w);
      }
    }
    // An expired contract cannot be read any more, so it is only asked for while it is listed.
    const listed = new Set(book.options.filter((o) => o.underlying === name).map((o) => o.id));
    let n = 0;
    for (const { contract, days } of wanted.values()) {
      if (!listed.has(contract.id)) continue;
      await read(contract, 'minute', days[0]!, days.at(-1)!, days);
      n++;
    }
    d.say(`${name}: ${n} options read`);
  }
  for (const name of d.watch.stocks) {
    const stock = book.stocks.get(name);
    if (!stock) {
      report.failed.push(`${name}: not in Zerodha's list`);
      continue;
    }
    await read(stock, 'minute', first, last, report.days);
    await read(stock, '15minute', first, last, report.days);
  }
  d.say(`Stocks: ${book.stocks.size} read`);
  d.store.setKv('saved', { at: d.now(), ...report });
  return report;
}
