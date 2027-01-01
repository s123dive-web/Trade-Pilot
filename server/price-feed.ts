// Live prices and 15-minute candles for PAPER and LIVE. Reads only. second() runs once a second.
import { candleClose, CANDLE_MS, fromIst, istDate, istMsOfDay, istTime, isSessionOpen, DAY, MINUTE, SESSION_CLOSE, SESSION_OPEN } from '../core/time.ts';
import { toPaise } from '../core/money.ts';
import type { Candle, CircuitLimits, Instrument, Quote } from '../core/types.ts';
import { KiteError, type KiteApi, type RawCandle } from '../brokers/kite/api.ts';
import { INDEX_ROWS, readInstruments } from '../brokers/kite/instruments.ts';
import { KiteTicker, type Tick } from '../brokers/kite/ticker.ts';
import type { MarketData, Store, Watch } from '../engine/types.ts';

/**
 * D14: Kite can still change a candle about 30 seconds after it closes. So the first read is after that, and a signal needs
 * two reads in a row, RETRY_MS apart, that say the same. After GIVE_UP_MS there is no signal from that candle.
 */
const FIRST_TRY_MS = 35_000;
const RETRY_MS = 5_000;
const GIVE_UP_MS = 90_000;
/** D51: how far this computer's clock may be from Kite's before no signal is taken. */
const MAX_CLOCK_OFF_MS = 5_000;
/** G11: signals of one check share one read of the circuit limits. */
const CIRCUIT_REUSE_MS = 60_000;
const QUOTE_WAIT_MS = 5_000;
/** D98: a price that the exchange made longer ago than this before it arrived is an old one, sent again or sent late. */
const OLD_PRICE_MS = 10_000;
const CHART_RETRY_MS = 30_000;
const PREPARE_RETRY_MS = 30_000;
const DAYS_BACK = 14;
/** Calendar days that hold this many market days, with room for holidays (D105). */
const daysBack = (sessions: number): number => Math.max(DAYS_BACK, Math.ceil(sessions * 1.4) + 14);
const PER_DAY = ((SESSION_CLOSE - SESSION_OPEN) * MINUTE) / CANDLE_MS;

/**
 * Turns Kite's rows into completed candles: today plus up to `days` earlier trading days.
 * An earlier day with a gap, and everything before it, is left out, so no indicator runs across a hole.
 */
export function cleanCandles(raw: RawCandle[], now: number, days: number): { candles: Candle[]; missing: string | null } {
  const today = istDate(now);
  const byDay = new Map<string, Candle[]>();
  for (const [at, open, high, low, close, volume] of raw) {
    const ts = Date.parse(at);
    const c: Candle = { ts, open: toPaise(open), high: toPaise(high), low: toPaise(low), close: toPaise(close), volume };
    if (c.low <= 0 || c.high < Math.max(c.open, c.close) || c.low > Math.min(c.open, c.close)) return { candles: [], missing: `the ${istTime(ts)} candle has impossible prices` };
    if (!isSessionOpen(ts) || candleClose(ts) > now) continue;
    const day = istDate(ts);
    byDay.set(day, [...(byDay.get(day) ?? []), c]);
  }
  const whole = (day: string, count: number): boolean => {
    const list = byDay.get(day) ?? [];
    const open = fromIst(day, '09:15');
    return list.length === count && list.every((c, i) => c.ts === open + i * CANDLE_MS);
  };
  const sinceOpen = Math.max(0, now - fromIst(today, '09:15'));
  const expected = Math.min(PER_DAY, Math.floor(sinceOpen / CANDLE_MS));
  if (!whole(today, expected)) return { candles: [], missing: 'a candle from today is missing' };
  const candles = [...(byDay.get(today) ?? [])];
  const earlier = [...byDay.keys()].filter((d) => d < today).sort().reverse().slice(0, days);
  for (const day of earlier) {
    if (!whole(day, PER_DAY)) break;
    candles.unshift(...byDay.get(day)!);
  }
  return { candles, missing: null };
}

/** The first message about a new instrument can come without bid and ask (D52). An index never has them. */
const complete = (i: Instrument, q: Quote): boolean => i.kind === 'INDEX' || (q.bid !== null && q.ask !== null);

interface Loaded {
  candles: Candle[];
  /** The same with the extra days a named strategy asks for. */
  long: Candle[];
  missing: string | null;
}

export interface FeedDeps {
  api: KiteApi;
  wsRoot: string;
  store: Store;
  now: () => number;
  accessToken: () => string | null;
  isTradingDay: () => boolean;
  want: () => { stocks: string[]; indices: string[]; warmupDays: number };
  /** O17: market days of candles before today that the named strategies need of this name. */
  warmupFor?: (w: Watch) => number;
  /** D109: market days it needs for a strategy that trades as the market opens. 0: none does. */
  openingDays?: (w: Watch) => number;
  onOpening?: (w: Watch, before: Candle[]) => void;
  /** Instruments of open positions: always subscribed and charted. */
  held: () => Instrument[];
  onTick: (instrumentId: string, q: Quote) => void;
  onCandles: (w: Watch, candles: Candle[], long: Candle[]) => void;
  onRefused: () => void;
  /** The price line was refused, which does not have to mean that the login is over (D97). */
  onLineRefused: () => void;
  /** Kite says one of the owner's orders changed. */
  onOrder: () => void;
  onChange: () => void;
  say: (text: string) => void;
}

export class PriceFeed implements MarketData {
  readonly candles = new Map<string, Candle[]>();
  /** The same reads with the extra days the named strategies ask for. */
  readonly long = new Map<string, Candle[]>();
  /** D109: the whole days before today, read once a day ahead of the open. */
  readonly before = new Map<string, { day: string; candles: Candle[] }>();
  private readonly beforeFailed = new Map<string, string>();
  /** Watched name to why it is stopped (N6: unknown stops trading and shows the reason). */
  readonly stopped = new Map<string, string>();
  watches: Watch[] = [];
  private readonly d: FeedDeps;
  private ticker: KiteTicker | null = null;
  private tickerToken: string | null = null;
  private readonly quotes = new Map<string, Quote>();
  private readonly byToken = new Map<number, Instrument>();
  private readonly waiting = new Map<string, Set<() => void>>();
  private readonly nextTry = new Map<string, number>();
  /** The last read of each watched name, waiting for a second one that says the same. */
  private readonly firstRead = new Map<string, string>();
  /** The candle each name last acted on, to notice when Kite changes it afterwards. */
  private readonly used = new Map<string, Candle>();
  private readonly circuits = new Map<string, CircuitLimits>();
  private chain: Instrument[] = [];
  private loadedDay: string | null = null;
  private nextPrepare = 0;
  private lastTick = 0;
  private startedAt = 0;
  private problem: string | null = null;
  private busy: Promise<void> | null = null;

  constructor(d: FeedDeps) {
    this.d = d;
  }

  // ---- MarketData ----

  quote(id: string): Quote | null {
    return this.quotes.get(id) ?? null;
  }
  options(): Instrument[] {
    return this.chain;
  }
  /** G11: read for all watched stocks at once. When that fails the last answer stands, and the gate looks at its age. */
  async circuit(i: Instrument): Promise<CircuitLimits | null> {
    const have = this.circuits.get(i.id);
    const token = this.d.accessToken();
    if (!token || (have && this.d.now() - have.ts < CIRCUIT_REUSE_MS)) return have ?? null;
    const ids = [...new Set([i.id, ...this.watches.filter((w) => w.kind === 'STOCK').map((w) => w.instrument.id)])];
    const ts = this.d.now();
    try {
      const found = await this.d.api.circuitLimits(ids, token);
      for (const id of ids) {
        const now = found.get(id);
        // Kite answered without them, so an older pair is no longer known to hold.
        if (now) this.circuits.set(id, { upper: toPaise(now.upper), lower: toPaise(now.lower), ts });
        else this.circuits.delete(id);
      }
    } catch (err) {
      if (!(err instanceof KiteError)) throw err;
      if (err.kind === 'TOKEN') this.d.onRefused();
      else this.d.say(`The circuit limits could not be read: ${err.message}`);
    }
    return this.circuits.get(i.id) ?? null;
  }
  /** D105: read afresh for each signal. What Kite says nothing about is left out. */
  async volumes(list: Instrument[]): Promise<ReadonlyMap<string, number> | null> {
    const token = this.d.accessToken();
    if (!token) return null;
    try {
      return await this.d.api.volumes(list.map((i) => i.id), token);
    } catch (err) {
      if (!(err instanceof KiteError)) throw err;
      if (err.kind === 'TOKEN') this.d.onRefused();
      else this.d.say(`The traded volume of the options could not be read: ${err.message}`);
      return null;
    }
  }
  async ensureQuote(i: Instrument): Promise<Quote | null> {
    this.subscribe([i]);
    const have = this.quote(i.id);
    if (have && this.d.now() - have.ts < QUOTE_WAIT_MS && complete(i, have)) return have;
    await new Promise<void>((resolve) => {
      const set = this.waiting.get(i.id) ?? new Set();
      this.waiting.set(i.id, set);
      const done = (): void => {
        clearTimeout(timer);
        set.delete(done);
        resolve();
      };
      const timer = setTimeout(done, QUOTE_WAIT_MS);
      set.add(done);
    });
    return this.quote(i.id);
  }

  // ---- status ----

  get connected(): boolean {
    return this.ticker?.connected ?? false;
  }
  /** Prices should be moving but nothing new has arrived for 10 seconds. Old prices do not count. */
  stale(): boolean {
    const now = this.d.now();
    return this.ticker !== null && isSessionOpen(now) && now - Math.max(this.lastTick, this.startedAt) > 10_000;
  }
  /** D51: what is wrong with this computer's clock, or null. Also null while Kite has not said the time. */
  clockTrouble(): string | null {
    const off = this.d.api.clockOffMs();
    if (off === null || Math.abs(off) <= MAX_CLOCK_OFF_MS) return null;
    return `This computer's clock is ${Math.round(Math.abs(off) / 1000)} seconds ${off > 0 ? 'ahead of' : 'behind'} Zerodha's`;
  }
  /** Why prices could not start, or null. */
  trouble(): string | null {
    return this.problem;
  }
  statusText(): string {
    if (this.problem) return this.problem;
    if (!this.d.accessToken()) return 'Waiting for the Zerodha login';
    if (!this.d.isTradingDay()) return 'Off: today is not a known trading day';
    if (!this.ticker) return 'Starting';
    return this.connected ? `Connected, watching ${this.byToken.size} instrument${this.byToken.size === 1 ? '' : 's'}` : 'Connection lost. Trying again by itself';
  }

  // ---- work ----

  second(): void {
    const token = this.d.accessToken();
    if (!token || !this.d.isTradingDay()) return this.stop();
    if (this.ticker && this.tickerToken !== token) this.stop();
    this.opening();
    if (this.busy) return;
    this.busy = this.work(token)
      .then(() => {
        // Between tries work() returns early, so only a loaded day counts as working again.
        if (this.loadedDay === istDate(this.d.now())) this.problem = null;
      })
      .catch((err: unknown) => {
        if (err instanceof KiteError && err.kind === 'TOKEN') return this.d.onRefused();
        throw err;
      })
      .catch((err: unknown) => this.fail(`Live prices are not ready: ${(err as Error).message}`))
      .finally(() => {
        this.busy = null;
      });
  }
  /** The first 15 minutes, before any candle of today has closed. */
  private opening(): void {
    const now = this.d.now();
    // One minute more, so the strategy itself decides at which second its window ends.
    if (!this.d.onOpening || !isSessionOpen(now) || istMsOfDay(now) > SESSION_OPEN * MINUTE + CANDLE_MS + MINUTE || this.clockTrouble()) return;
    for (const w of this.watches) {
      const b = this.before.get(w.instrument.id);
      if (b?.day === istDate(now)) this.d.onOpening(w, b.candles);
    }
  }
  /** Resolves when the work started by second() is done. */
  async idle(): Promise<void> {
    await this.busy;
  }
  /** After a watchlist change. */
  reload(): void {
    this.loadedDay = null;
    this.nextPrepare = 0;
  }
  stop(): void {
    if (!this.ticker && this.loadedDay === null) return;
    this.ticker?.stop();
    this.ticker = null;
    this.tickerToken = null;
    this.byToken.clear();
    this.quotes.clear();
    this.circuits.clear();
    this.reload();
    this.d.onChange();
  }

  private fail(text: string): void {
    if (this.problem !== text) this.d.say(text);
    this.problem = text;
    this.d.onChange();
  }

  private async work(token: string): Promise<void> {
    const now = this.d.now();
    if (this.loadedDay !== istDate(now)) {
      if (now < this.nextPrepare) return;
      this.nextPrepare = now + PREPARE_RETRY_MS;
      await this.prepare(token);
      // The login may have ended while the lists were loading.
      if (this.d.accessToken() !== token) return;
    }
    if (!this.ticker) {
      this.startedAt = now;
      this.tickerToken = token;
      this.ticker = new KiteTicker({
        url: `${this.d.wsRoot}?${new URLSearchParams({ api_key: this.d.api.apiKey, access_token: token })}`,
        onTicks: (t) => this.onTicks(t), onStatus: this.d.onChange, onRefused: this.d.onLineRefused, onOrder: this.d.onOrder,
      });
      this.ticker.subscribe([...this.byToken.keys()]);
    }
    this.subscribe(this.d.held());
    await this.fetchCandles(token);
  }

  private async prepare(token: string): Promise<void> {
    const want = this.d.want();
    const exchanges = new Set<string>(want.stocks.length > 0 ? ['NSE'] : []);
    for (const name of want.indices) exchanges.add(INDEX_ROWS[name]!.exchange).add(INDEX_ROWS[name]!.options);
    const lists: string[] = [];
    for (const e of exchanges) lists.push(await this.d.api.instruments(e, token));
    const book = readInstruments(lists, want);

    this.stopped.clear();
    this.watches = [];
    this.chain = book.options;
    for (const name of want.indices) {
      const instrument = book.indices.get(name);
      const why = !instrument || instrument.token === 0 ? `${name} is not in today's instruments list` : (book.broken.get(name) ?? (book.options.some((o) => o.underlying === name) ? null : `No ${name} options in today's instruments list`));
      if (why) this.stopped.set(name, why);
      else this.watches.push({ underlying: name, kind: 'INDEX', instrument: instrument! });
    }
    for (const name of want.stocks) {
      const instrument = book.stocks.get(name);
      const why = !instrument || instrument.token === 0 ? `${name} is not in today's NSE instruments list` : instrument.tickPaise < 1 ? `Tick size for ${name} is missing in the instruments list` : null;
      if (why) this.stopped.set(name, why);
      else this.watches.push({ underlying: name, kind: 'STOCK', instrument: instrument! });
    }
    this.loadedDay = istDate(this.d.now());
    this.problem = null;
    this.nextTry.clear();
    this.subscribe(this.watches.map((w) => w.instrument));
    this.d.say(`Loaded today's instruments. Watching ${this.watches.map((w) => w.underlying).join(', ') || 'nothing'}`);
    for (const why of this.stopped.values()) this.d.say(`${why}. It will not be traded`);
  }

  private subscribe(list: Instrument[]): void {
    for (const i of list) this.byToken.set(i.token, i);
    this.ticker?.subscribe(list.map((i) => i.token));
  }

  private onTicks(ticks: Tick[]): void {
    const ts = this.d.now();
    for (const t of ticks) {
      const i = this.byToken.get(t.token);
      if (!i) continue;
      const made = this.oldSince(t, ts);
      const q: Quote = { bid: t.bid, ask: t.ask, ltp: t.ltp, ts: made ?? ts, ...(t.bids && t.asks ? { bids: t.bids, asks: t.asks } : {}) };
      if (made !== null) {
        // Kept with its real age, so every check of freshness sees it. It fills nothing and reaches no target.
        if ((this.quotes.get(i.id)?.ts ?? 0) < made) this.quotes.set(i.id, q);
        continue;
      }
      this.lastTick = ts;
      this.quotes.set(i.id, q);
      if (complete(i, q)) for (const done of this.waiting.get(i.id) ?? []) done();
      this.d.onTick(i.id, q);
    }
  }

  /** D98: when an old price was made, on this computer's clock. null for a price of now, and when it cannot be told. */
  private oldSince(t: Tick, arrived: number): number | null {
    const off = this.d.api.clockOffMs();
    if (t.madeAt === null || off === null) return null;
    const made = t.madeAt + off;
    return arrived - made > OLD_PRICE_MS ? made : null;
  }

  /** Shared by PAPER and LIVE, so switching mode never acts on a candle that was already used (D26). */
  private doneKey = (underlying: string): string => `candle-done:${underlying}`;

  private async fetchCandles(token: string): Promise<void> {
    const at = this.d.now();
    const candlesToday = Math.min(PER_DAY, Math.floor((istMsOfDay(at) - SESSION_OPEN * MINUTE) / CANDLE_MS));
    const boundary = fromIst(istDate(at), '09:15') + candlesToday * CANDLE_MS;
    const last = boundary - CANDLE_MS;
    // D84: every read that is due starts now, and each is dealt with when its own answer comes. The Kite client spaces
    // the requests. A slow answer for one name then costs that name its time, not the names behind it.
    const reads: Promise<void>[] = [];

    if (istMsOfDay(at) < SESSION_OPEN * MINUTE + CANDLE_MS) {
      const today = istDate(at);
      for (const w of this.watches) {
        const days = this.d.openingDays?.(w) ?? 0;
        if (days === 0 || this.before.get(w.instrument.id)?.day === today || at < (this.nextTry.get(`before:${w.underlying}`) ?? 0)) continue;
        this.nextTry.set(`before:${w.underlying}`, at + CHART_RETRY_MS);
        reads.push(this.raw(w.instrument, token, daysBack(days)).then((raw) => {
          const { candles, missing } = cleanCandles(raw.filter(([t]) => istDate(Date.parse(t)) < today), fromIst(today, '09:00'), days);
          if (missing) this.d.say(`${w.underlying}: the days before today could not be used, because ${missing}`);
          else this.before.set(w.instrument.id, { day: today, candles });
        }, (err: unknown) => {
          if (!(err instanceof KiteError) || err.kind === 'TOKEN') throw err;
          // Once a day for each name: until the read works, this stock cannot be traded at the open.
          if (this.beforeFailed.get(w.instrument.id) === today) return;
          this.beforeFailed.set(w.instrument.id, today);
          this.d.say(`${w.underlying}: the days before today could not be read (${err.message}). It is tried again, and no trade at the open is possible until it works`);
        }));
      }
    }
    if (candlesToday > 0) {
      for (const w of this.watches) {
        const done = (this.d.store.getKv<number>(this.doneKey(w.underlying)) ?? 0) >= last;
        // After a restart the candle may be done already, but the chart still needs its candles.
        if ((done && this.candles.has(w.instrument.id)) || at < boundary + FIRST_TRY_MS || at < (this.nextTry.get(w.underlying) ?? 0)) continue;
        reads.push(this.load(w, token).then((read) => this.onRead(w, done, boundary, read)));
      }
    }
    // Contracts in a trade get a chart too, but never raise signals.
    for (const i of this.d.held()) {
      if (this.watches.some((w) => w.instrument.id === i.id)) continue;
      if ((this.candles.get(i.id)?.at(-1)?.ts ?? 0) >= last || at < (this.nextTry.get(i.id) ?? boundary + FIRST_TRY_MS)) continue;
      this.nextTry.set(i.id, at + CHART_RETRY_MS);
      reads.push(this.raw(i, token).then((raw) => {
        const day = istDate(this.d.now());
        // A thinly traded contract can have gaps. That is fine for a picture, not for a signal.
        this.candles.set(i.id, raw.map(([t, o, h, l, c, v]) => ({ ts: Date.parse(t), open: toPaise(o), high: toPaise(h), low: toPaise(l), close: toPaise(c), volume: v })).filter((c) => istDate(c.ts) === day));
        this.d.onChange();
      }, () => undefined));
    }
    // All of them are waited for, so the next round never asks for a name whose answer is still on its way.
    const failed = (await Promise.allSettled(reads)).find((r) => r.status === 'rejected');
    if (failed) throw failed.reason;
  }

  /** What one read of the candle that just closed leads to. Nothing in here waits, so two answers never mix. */
  private onRead(w: Watch, done: boolean, boundary: number, { candles, long, missing: gap }: Loaded): void {
    const last = boundary - CANDLE_MS;
    // Only a candle that may raise a signal needs the second read. A chart does not.
    const late = this.d.now() > boundary + GIVE_UP_MS;
    const doubt = gap || done ? null : (this.clockTrouble() ?? this.unsettled(w.underlying, long));
    const missing = gap ?? (late ? null : doubt);
    if (missing && !late) {
      this.nextTry.set(w.underlying, this.d.now() + RETRY_MS);
      return;
    }
    if (!missing) {
      this.candles.set(w.instrument.id, candles);
      this.long.set(w.instrument.id, long);
    }
    if (missing) this.nextTry.set(w.underlying, this.d.now() + CHART_RETRY_MS);
    if (done) return;
    this.firstRead.delete(w.underlying);
    // Written before the engine runs, so a crash can never act on the same candle twice.
    this.d.store.setKv(this.doneKey(w.underlying), last);
    if (late && this.startedAt > boundary) {
      // The app or the login came after this candle closed. That is normal, not a fault.
      this.d.say(`${w.underlying}: ready. The first candle to count is the one that closes next`);
    } else if (late) {
      const why = missing ? `The ${istTime(last)} candle did not arrive in time (${missing})` : `The ${istTime(last)} candle was not certain in time${doubt ? ` (${doubt})` : ''}`;
      this.stopped.set(w.underlying, `${w.underlying}: ${why}. No signal was taken from it`);
      this.d.say(this.stopped.get(w.underlying)!);
    } else {
      this.stopped.delete(w.underlying);
      this.noticeChange(w.underlying, candles);
      this.d.onCandles(w, candles, long);
    }
    this.d.onChange();
  }

  /** null when this read says exactly what the one before it said. */
  private unsettled(name: string, candles: Candle[]): string | null {
    const text = JSON.stringify(candles);
    if (this.firstRead.get(name) === text) return null;
    this.firstRead.set(name, text);
    return 'two reads in a row did not say the same';
  }
  /** D14: shows how often Kite changes a candle after the app has acted on it. */
  private noticeChange(name: string, candles: Candle[]): void {
    const before = this.used.get(name);
    const after = before && candles.find((c) => c.ts === before.ts);
    if (after && JSON.stringify(after) !== JSON.stringify(before)) {
      this.d.say(`${name}: Zerodha changed the ${istTime(before.ts)} candle after the app had used it. Its close was ${before.close / 100} and is now ${after.close / 100}`);
    }
    this.used.set(name, candles.at(-1)!);
  }

  private raw(i: Instrument, token: string, back = DAYS_BACK): Promise<RawCandle[]> {
    const now = this.d.now();
    return this.d.api.candles(i.token, `${istDate(now - back * DAY)} 09:15:00`, `${istDate(now)} 15:30:00`, token);
  }
  private async load(w: Watch, token: string): Promise<Loaded> {
    try {
      const [usual, more] = [this.d.want().warmupDays, this.d.warmupFor?.(w) ?? 0];
      const raw = await this.raw(w.instrument, token, daysBack(more));
      const read = cleanCandles(raw, this.d.now(), usual);
      return { ...read, long: more > usual ? cleanCandles(raw, this.d.now(), more).candles : read.candles };
    } catch (err) {
      if (err instanceof KiteError && err.kind !== 'TOKEN') return { candles: [], long: [], missing: err.message };
      throw err;
    }
  }
}
