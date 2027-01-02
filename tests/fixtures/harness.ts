// Test helpers. All prices and instruments here are made-up.
import { ReplayBroker } from '../../brokers/replay.ts';
import { PaperBroker } from '../../brokers/paper.ts';
import { isTerminal, type Broker, type BrokerOrder, type OrderChange, type OrderRequest } from '../../brokers/types.ts';
import type { SimBroker } from '../../brokers/sim.ts';
import { Engine, type EngineDeps } from '../../engine/engine.ts';
import { ReplayClock, ReplayDriver, ReplayMarket } from '../../engine/replay-driver.ts';
import type { EngineConfig, MarketData, RuleSet, Watch } from '../../engine/types.ts';
import { fromIst } from '../../core/time.ts';
import type { Candle, CircuitLimits, Instrument, PaperTests, Quote } from '../../core/types.ts';
import { Db } from '../../server/db.ts';
import { fixtureRates, sampleCandles, strategy } from './load.ts';

export const engineCfg = (over: Partial<EngineConfig['limits']> = {}): EngineConfig => ({
  signal: strategy.signal,
  gates: strategy.gates,
  execution: strategy.execution,
  limits: { ...strategy.paper_limits, ...over },
  charges: fixtureRates,
});

export function replayRig(o: { sets?: RuleSet[]; candles?: Candle[]; db?: Db; index?: number; limits?: Partial<EngineConfig['limits']>; tests?: PaperTests } = {}) {
  const candles = o.candles ?? sampleCandles();
  const db = o.db ?? new Db(':memory:');
  const clock = new ReplayClock(candles[0]!.ts);
  const market = new ReplayMarket(clock);
  const broker = new ReplayBroker(db, clock.now);
  const errors: string[] = [];
  const engine = new Engine({
    mode: 'REPLAY', store: db, broker, simTick: (id, q) => broker.onTick(id, q), market, now: clock.now, sleep: async () => undefined,
    cfg: () => ({ ...engineCfg(o.limits), ...(o.tests ? { tests: o.tests } : {}), ...(o.sets ? { sets: structuredClone(o.sets) } : {}) }), status: () => ({ sessionValid: false, dayStatus: { kind: 'TRADING' } }),
    onError: (w, e) => errors.push(`${w}: ${(e as Error).message}`),
  });
  const driver = new ReplayDriver({ candles, engine, clock, market, squareOff: strategy.signal.square_off, index: o.index ?? 0 });
  driver.restore();
  const playAll = async () => {
    while (!driver.done) await driver.step();
  };
  return { db, clock, market, broker, engine, driver, errors, playAll };
}

export const STOCK: Instrument = { id: 'NSE:MADEUP', token: 111, symbol: 'MADEUP', exchange: 'NSE', kind: 'STOCK', underlying: 'MADEUP', lotSize: 1, tickPaise: 5 };
export const STOCK_WATCH: Watch = { underlying: 'MADEUP', kind: 'STOCK', instrument: STOCK };
export const NIFTY: Instrument = { id: 'NSE:NIFTY 50', token: 256265, symbol: 'NIFTY 50', exchange: 'NSE', kind: 'INDEX', underlying: 'NIFTY', lotSize: 1, tickPaise: 5 };
export const NIFTY_WATCH: Watch = { underlying: 'NIFTY', kind: 'INDEX', instrument: NIFTY };

export const openOrders = async (b: Broker): Promise<BrokerOrder[]> => (await b.orders()).filter((o) => !isTerminal(o.status));

/** A broker whose behaviour a test controls by hand. */
export class HandBroker implements Broker {
  readonly mode = 'PAPER' as const;
  readonly book: BrokerOrder[] = [];
  readonly calls: string[] = [];
  /** Return an error to throw. 'after' means the order reached the book first. */
  onPlace: (req: OrderRequest) => { error: Error; when: 'before' | 'after' } | null = () => null;
  ignoreCancel = false;

  async placeOrder(req: OrderRequest) {
    this.calls.push(`place ${req.type} ${req.side} ${req.qty}`);
    const trouble = this.onPlace(req);
    if (trouble?.when === 'before') throw trouble.error;
    const o: BrokerOrder = {
      id: `H${this.book.length + 1}`, tag: req.tag, instrumentId: req.instrument.id, side: req.side, qty: req.qty, filled: 0, avgPaise: 0, type: req.type,
      status: req.type === 'SL' ? 'TRIGGER_PENDING' : 'OPEN', limitPaise: req.limitPaise ?? null, triggerPaise: req.triggerPaise ?? null, updatedAt: 0,
    };
    this.book.push(o);
    this.assertNeverTwoClosers();
    if (trouble) throw trouble.error;
    return { orderId: o.id };
  }
  async modifyOrder(id: string, change: OrderChange) {
    this.calls.push(`modify ${change.qty}`);
    Object.assign(this.book.find((o) => o.id === id)!, change);
  }
  async cancelOrder(id: string) {
    const o = this.book.find((x) => x.id === id)!;
    this.calls.push(`cancel ${o.type}`);
    if (!this.ignoreCancel && !isTerminal(o.status)) o.status = 'CANCELLED';
  }
  async getOrder(id: string) {
    const o = this.book.find((x) => x.id === id);
    return o ? { ...o } : null;
  }
  async findByTag(tag: string) {
    const o = this.book.find((x) => x.tag === tag);
    return o ? { ...o } : null;
  }
  async orders() {
    return this.book;
  }
  async positions() {
    return [];
  }
  async availableMargin() {
    return null;
  }
  fill(o: BrokerOrder, qty: number, price: number) {
    o.avgPaise = Math.round((o.avgPaise * o.filled + price * qty) / (o.filled + qty));
    o.filled += qty;
    if (o.filled === o.qty) o.status = 'COMPLETE';
  }
  live(type: string) {
    return this.book.find((o) => o.type === type && !isTerminal(o.status))!;
  }
  /** O6: two orders that could both close the same position must never be open together. */
  private assertNeverTwoClosers() {
    const entrySide = this.book[0]!.side;
    const closers = this.book.filter((o) => o.side !== entrySide && !isTerminal(o.status));
    if (closers.length > 1) throw new Error('two closing orders are open together');
  }
}

export class HandMarket implements MarketData {
  quotes = new Map<string, Quote>();
  chain: Instrument[] = [];
  /** Made-up limits far from every price, so G11 passes unless a test sets others. */
  limits: Omit<CircuitLimits, 'ts'> | null = { upper: 10_000_000, lower: 100 };
  now: () => number = () => 0;
  quote(id: string) {
    return this.quotes.get(id) ?? null;
  }
  async ensureQuote(i: Instrument) {
    return this.quote(i.id);
  }
  options() {
    return this.chain;
  }
  async circuit(_i: Instrument) {
    return this.limits && { ...this.limits, ts: this.now() };
  }
}

/** An engine on a hand-driven clock and market. Uses PaperBroker unless given another broker. */
export function paperRig(o: { broker?: Broker; db?: Db; at?: string; limits?: Partial<EngineConfig['limits']>; status?: EngineDeps['status']; tests?: Partial<PaperTests>; sets?: RuleSet[]; profitCheck?: boolean; orderMax?: Record<string, number>; riskRoom?: boolean; resultsToday?: MarketData['resultsToday'] } = {}) {
  const db = o.db ?? new Db(':memory:');
  let t = fromIst('2026-12-22', o.at ?? '13:45');
  const now = () => t;
  const market = new HandMarket();
  market.now = now;
  if (o.resultsToday) Object.assign(market, { resultsToday: o.resultsToday });
  const sim = o.broker ? null : new PaperBroker(db, now);
  const broker: Broker = o.broker ?? (sim as SimBroker);
  const errors: string[] = [];
  const tests: PaperTests = { ...strategy.paper_tests, ...o.tests };
  const engine = new Engine({
    mode: 'PAPER', store: db, broker, ...(sim ? { simTick: (id: string, q: Quote) => sim.onTick(id, q) } : {}), market, now,
    sleep: async (ms) => { t += ms; }, cfg: () => ({ ...engineCfg(o.limits), tests, ...(o.sets ? { sets: structuredClone(o.sets) } : {}), ...(o.orderMax ? { orderMax: o.orderMax } : {}), profitCheck: o.profitCheck ?? false, riskRoom: o.riskRoom ?? false }),
    status: o.status ?? (() => ({ sessionValid: true, dayStatus: { kind: 'TRADING' } })), onError: (w, e) => errors.push(`${w}: ${(e as Error).message}`),
  });
  return {
    db, engine, broker, market, errors, now, tests,
    setTime: (hhmm: string) => { t = fromIst('2026-12-22', hhmm); },
    wait: async (ms: number) => { t += ms; await engine.onTimer(); },
    tick: async (id: string, ltp: number, spread = 0) => {
      t += 100;
      const q = { bid: ltp - spread, ask: ltp, ltp, ts: t };
      market.quotes.set(id, q);
      await engine.onTick(id, q);
    },
  };
}

/** Sample candles up to and including the one that fires signal n (0, 1 or 2). */
export function candlesToSignal(n: 0 | 1 | 2): Candle[] {
  const ends = ['2026-12-22 13:30', '2026-12-23 09:30', '2026-12-23 13:15'] as const;
  const [d, t] = ends[n].split(' ');
  return sampleCandles().filter((c) => c.ts <= fromIst(d!, t!));
}
