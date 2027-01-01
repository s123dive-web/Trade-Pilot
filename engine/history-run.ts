// O16: plays past market days through the PAPER engine, minute by minute, on a clock of its own.
// It has no network and no file. Every rule, gate, size, stop, target, exit and charge is the engine's, not a copy.
import { breakInside, daysBefore, type DaysBefore } from '../core/day-break.ts';
import { covers, warmupOf } from '../core/named.ts';
import { roundToTick } from '../core/money.ts';
import { CANDLE_MS, candleClose, fromIst, MINUTE, SESSION_CLOSE, SESSION_OPEN } from '../core/time.ts';
import type { Candle, Instrument, Quote } from '../core/types.ts';
import { PaperBroker } from '../brokers/paper.ts';
import { Engine } from './engine.ts';
import { MemoryStore } from './memory-store.ts';
import type { EngineConfig, JournalRow, MarketData, Position, Watch } from './types.ts';

/** A check comes about a minute after its candle closed, as in PAPER (D14). */
const CHECK_AFTER_MS = MINUTE;
const CANDLES_A_DAY = ((SESSION_CLOSE - SESSION_OPEN) * MINUTE) / CANDLE_MS;

export interface PastPrices {
  /** Market days to play, oldest first. */
  days: string[];
  /** Every market day known, also those before the first one played, for the indicators. */
  known: string[];
  /** In the order the app checks them. */
  watches: Watch[];
  minutes(id: string, day: string): Candle[] | null;
  quarters(id: string, day: string): Candle[] | null;
  /** How many 15-minute candles a whole day of a stock had, when the exchange stopped trading in stocks earlier (D88). */
  stockCandles?(day: string): number;
  /** The options that could be bought that day. Empty when Zerodha has none any more. */
  options(day: string): Instrument[];
}
export interface HistoryOptions {
  prices: PastPrices;
  cfg: EngineConfig;
  /** How far the bid and the ask are taken to be from the last price, in percent. */
  halfSpreadPct: { stocks: number; options: number };
}
export interface HistoryOutcome {
  positions: Position[];
  journal: JournalRow[];
  /** Signals on an index whose option has no saved price. */
  noPrice: JournalRow[];
  /** Checks that could not be made, because a candle is missing. */
  notChecked: { underlying: string; day: string }[];
  errors: string[];
}

/** A stock that may trade at the open, with its earlier candles and what they say to each strategy. */
interface Opening {
  w: Watch;
  before: Candle[];
  leans: DaysBefore[];
}

export async function playHistory({ prices, cfg, halfSpreadPct }: HistoryOptions): Promise<HistoryOutcome> {
  const out: HistoryOutcome = { positions: [], journal: [], noPrice: [], notChecked: [], errors: [] };
  const store = new MemoryStore();
  let now = 0;
  /** Only the order guard reads it: its one request a second is waited for without moving the clock of the day. */
  let steady = 0;
  let day = '';
  let chain: Instrument[] = [];
  const known = new Map<string, Instrument>(prices.watches.map((w) => [w.instrument.id, w.instrument]));
  /** The price of each instrument now. Set by the player only, so an engine never sees a later one. */
  const at = new Map<string, Quote>();
  const minutes = new Map<string, Map<number, Candle>>();
  /** The stock whose break inside a minute is being looked at. */
  let breaking: string | null = null;

  const minuteOf = (id: string, ts: number): Candle | undefined => {
    let bars = minutes.get(id);
    if (!bars) {
      bars = new Map((prices.minutes(id, day) ?? []).map((c) => [c.ts, c]));
      minutes.set(id, bars);
    }
    return bars.get(ts);
  };
  const quoteAt = (i: Instrument, price: number): Quote => {
    if (i.kind === 'INDEX') return { bid: null, ask: null, ltp: price, ts: now };
    const half = (price * (i.kind === 'OPTION' ? halfSpreadPct.options : halfSpreadPct.stocks)) / 100;
    const bid = Math.max(i.tickPaise, roundToTick(price - half, i.tickPaise, 'nearest'));
    return { bid, ask: Math.max(bid + i.tickPaise, roundToTick(price + half, i.tickPaise, 'nearest')), ltp: price, ts: now };
  };
  const market: MarketData = {
    quote: (id) => at.get(id) ?? null,
    async ensureQuote(i) {
      known.set(i.id, i);
      const bar = minuteOf(i.id, now - (now % MINUTE));
      // Without a trade in this minute the last price is old, and the engine refuses an old price (G9).
      // Inside a minute the price of a break stands, not the one the minute began with (D117).
      if (bar && i.id !== breaking) at.set(i.id, quoteAt(i, bar.open));
      return at.get(i.id) ?? null;
    },
    options: () => chain,
    volumes: async (list) => new Map(list.flatMap((i) => {
      const bars = prices.minutes(i.id, day)?.filter((c) => c.ts < now - (now % MINUTE)) ?? [];
      return bars.length > 0 ? [[i.id, bars.reduce((n, c) => n + c.volume, 0)]] : [];
    })),
    // Past circuit limits are not known. These are wide enough to let every stock through (O16).
    circuit: async () => ({ upper: Number.MAX_SAFE_INTEGER, lower: 1, ts: now }),
  };
  const broker = new PaperBroker(store, () => now);
  const engine = new Engine({
    mode: 'PAPER', store, broker, simTick: (id, q) => broker.onTick(id, q), market, now: () => now, steady: () => steady,
    sleep: async (ms) => {
      steady += Math.ceil(ms);
    },
    cfg: () => cfg, status: () => ({ sessionValid: true, dayStatus: { kind: 'TRADING' } }),
    onJournal: (row) => {
      out.journal.push(row);
      if (row.kind !== 'SKIPPED' || !row.underlying) return;
      const bought = chain.find((o) => o.symbol === row.symbol);
      const lost = row.code === 'CONTRACT' ? chain.every((o) => o.underlying !== row.underlying) : (row.code === 'G6' || row.code === 'G9') && bought && !minuteOf(bought.id, now - (now % MINUTE));
      if (lost) out.noPrice.push(row);
    },
    onError: (where, err) => out.errors.push(`${where}: ${(err as Error).message}`),
  });
  const tick = async (i: Instrument, price: number): Promise<void> => {
    const q = quoteAt(i, price);
    at.set(i.id, q);
    await engine.onTick(i.id, q);
  };
  /** What open trades depend on: their contracts, and before those the index that ends some of them (D103). */
  const held = (): Instrument[] => {
    const live = engine.live();
    return [...new Map([...live.flatMap((p) => (p.byIndex ? [p.byIndex.index] : [])), ...live.map((p) => p.instrument)].map((i) => [i.id, i])).values()];
  };
  const tickOpens = async (ts: number): Promise<void> => {
    for (const i of held()) {
      const bar = minuteOf(i.id, ts);
      if (bar) await tick(i, bar.open);
    }
  };

  /** Earlier days the named strategies ask for. */
  const moreFor = (w: Watch): number => Math.max(0, ...(cfg.sets ?? []).flatMap((s) => (s.named && covers(s.named, w) ? [warmupOf(s.named)] : [])));

  /** Completed candles of today and up to `warmup` earlier market days, without a hole, as the app hands them to the engine. */
  const candlesFor = (w: Watch, close: number, days: number): Candle[] | null => {
    const today = (prices.quarters(w.instrument.id, day) ?? []).filter((c) => candleClose(c.ts) <= close);
    const open = fromIst(day, '09:15');
    if (today.length !== (close - open) / CANDLE_MS || !today.every((c, n) => c.ts === open + n * CANDLE_MS)) return null;
    const list = [...today];
    const earlier = prices.known.filter((d) => d < day).slice(-days).reverse();
    for (const d of earlier) {
      const past = prices.quarters(w.instrument.id, d);
      const whole = (w.kind === 'STOCK' ? prices.stockCandles?.(d) : undefined) ?? CANDLES_A_DAY;
      if (!past || past.length !== whole || past.at(-1)!.ts !== fromIst(d, '09:15') + (whole - 1) * CANDLE_MS) break;
      list.unshift(...past);
    }
    return list;
  };

  /** Inside one minute only its lowest and highest price are known. If a stop and a target both lie in it, the stop counts. */
  const insideMinute = async (ts: number, fresh: Set<string>): Promise<void> => {
    const hits = engine.live().filter((p) => p.state === 'OPEN').flatMap((p) => {
      const look = (on: Instrument, up: boolean, l: { stop: number; target: number | null }) => {
        const bar = minuteOf(on.id, ts);
        if (!bar) return [];
        const reached = up ? bar.low <= l.stop : bar.high >= l.stop;
        const target = l.target !== null && (up ? bar.high >= l.target : bar.low <= l.target);
        // Bought or sold inside this very minute (D117): the price before that does not count. Its close came after for sure, and so did the
        // target, which lies beyond the entry. With both the stop and the target in the minute, the stop counts here too.
        const stop = reached && (!fresh.has(p.id) || target || (up ? bar.close <= l.stop : bar.close >= l.stop));
        return stop || target ? [{ p, on, stop, both: stop && target, price: stop ? l.stop : l.target!, far: Math.abs((stop ? l.stop : l.target!) - bar.open) / bar.open }] : [];
      };
      return [...(p.byIndex ? look(p.byIndex.index, p.direction === 'LONG', p.byIndex) : []), ...look(p.instrument, p.side === 'BUY', { stop: p.stopPaise, target: p.targetPaise })];
    });
    // Stops first. A trade whose target is in the same minute goes before the rest, or their prices could give it the target.
    hits.sort((a, b) => Number(b.stop) - Number(a.stop) || Number(b.both) - Number(a.both) || a.far - b.far);
    for (const { p, on, price } of hits) {
      const still = () => engine.live().some((x) => x.id === p.id);
      // The first tick reaches the price, and the order it sets off is filled by the next one.
      for (let n = 0; n < 2 && still(); n += 1) await tick(on, price);
    }
    // A stop-loss that follows the price has seen the best price of this minute. It counts from the next minute on, because the order inside a minute is not known.
    for (const p of engine.live().filter((x) => x.state === 'OPEN' && x.byIndex?.trail !== undefined)) {
      const bar = minuteOf(p.byIndex!.index.id, ts);
      if (bar) await tick(p.byIndex!.index, p.direction === 'LONG' ? bar.high : bar.low);
    }
  };

  /**
   * D117: the app looks every second, so it also sees a price that goes past yesterday's high or low inside a minute and is back before the next one.
   * It gets the first price past the level, and its order meets the same price. Gives the trades made this way.
   */
  const breaksInside = async (ts: number, opening: Opening[]): Promise<Set<string>> => {
    const had = new Set(engine.live().map((p) => p.id));
    now = ts + MINUTE / 2;
    for (const { w, before, leans } of opening) {
      const bar = minuteOf(w.instrument.id, ts);
      if (!bar) continue;
      for (const b of leans) {
        const price = breakInside(b, bar, w.instrument.tickPaise);
        if (price === null) continue;
        breaking = w.instrument.id;
        at.set(breaking, quoteAt(w.instrument, price));
        engine.onOpening(w, before);
        await engine.idle();
        await tick(w.instrument, price);
        breaking = null;
      }
    }
    return new Set(engine.live().map((p) => p.id).filter((id) => !had.has(id)));
  };

  for (day of prices.days) {
    minutes.clear();
    at.clear();
    chain = prices.options(day);
    const open = fromIst(day, '09:15');
    // PAPER would stay stopped until the owner turns the switch off. Here every day starts with it off.
    if (engine.kill().on) await engine.setKill(false, 'a new day in the simulation');
    const holes = new Set<string>();
    // A stock the days before say nothing about cannot trade at the open, so it is not looked at every minute.
    const opening = prices.watches.flatMap((w): Opening[] => {
      const rules = (cfg.sets ?? []).flatMap((s) => (s.named?.kind === 'day-break' && covers(s.named, w) ? [s.named] : []));
      const before = rules.length > 0 ? (candlesFor(w, open, moreFor(w)) ?? []) : [];
      const leans = rules.map((r) => daysBefore(before, r, day)).filter((b) => b.lean !== null);
      return leans.length > 0 ? [{ w, before, leans }] : [];
    });
    for (let ts = open; ts < open + CANDLES_A_DAY * CANDLE_MS; ts += MINUTE) {
      now = ts;
      steady += MINUTE;
      await tickOpens(ts);
      // Live prices are looked at every second as the market opens (D109). Here the first price of each minute is known for sure, and breaksInside sees the rest.
      // A live look comes a moment after 09:30:00, which is too late, so that minute is left out.
      for (const { w, before } of ts < open + CANDLE_MS ? opening : []) {
        const bar = minuteOf(w.instrument.id, ts);
        if (!bar) continue;
        at.set(w.instrument.id, quoteAt(w.instrument, bar.open));
        engine.onOpening(w, before);
        await engine.idle();
      }
      const close = ts - CHECK_AFTER_MS;
      if (close > open && (close - open) % CANDLE_MS === 0) {
        for (const w of prices.watches) {
          const candles = candlesFor(w, close, cfg.signal.warmup_trading_days);
          const more = moreFor(w);
          if (candles) await engine.onCandles(w, candles, more > cfg.signal.warmup_trading_days ? candlesFor(w, close, more)! : candles);
          else holes.add(w.underlying);
        }
      }
      await engine.onTimer();
      await engine.idle();
      // Orders of this minute meet the next price, which is taken to be the same one.
      now = ts + 1000;
      await tickOpens(ts);
      const fresh = ts < open + CANDLE_MS ? await breaksInside(ts, opening) : new Set<string>();
      now = ts + MINUTE - 1000;
      await insideMinute(ts, fresh);
    }
    await engine.idle();
    out.notChecked.push(...[...holes].map((underlying) => ({ underlying, day })));
  }
  out.positions = store.positions('PAPER');
  return out;
}
