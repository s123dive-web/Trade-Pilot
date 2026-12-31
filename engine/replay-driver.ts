// Plays sample candles into the engine as a few exact prices per candle. The clock is virtual.
import { candleClose, fromIst, istDate } from '../core/time.ts';
import type { Candle, Instrument, Quote } from '../core/types.ts';
import type { Engine } from './engine.ts';
import type { MarketData, Watch } from './types.ts';

export const SAMPLE: Instrument = {
  id: 'NSE:SAMPLE', token: 0, symbol: 'SAMPLE', exchange: 'NSE', kind: 'STOCK', underlying: 'SAMPLE', lotSize: 1, tickPaise: 1,
};
export const SAMPLE_WATCH: Watch = { underlying: 'SAMPLE', kind: 'STOCK', instrument: SAMPLE };

export class ReplayClock {
  private t: number;
  constructor(t: number) {
    this.t = t;
  }
  now = (): number => this.t;
  set(t: number): void {
    this.t = t;
  }
}

/** One instrument, bid = ask = last price, always fresh (O6 ReplayBroker). */
export class ReplayMarket implements MarketData {
  private last: number | null = null;
  private readonly clock: ReplayClock;
  constructor(clock: ReplayClock) {
    this.clock = clock;
  }
  set(price: number): Quote {
    this.last = price;
    return this.quote()!;
  }
  quote(): Quote | null {
    return this.last === null ? null : { bid: this.last, ask: this.last, ltp: this.last, ts: this.clock.now() };
  }
  async ensureQuote(): Promise<Quote | null> {
    return this.quote();
  }
  options(): Instrument[] {
    return [];
  }
  /** G11 is not checked in REPLAY. */
  async circuit(): Promise<null> {
    return null;
  }
}

export class ReplayDriver {
  readonly candles: Candle[];
  index: number;
  private readonly engine: Engine;
  private readonly clock: ReplayClock;
  private readonly market: ReplayMarket;
  private readonly squareOff: string;

  constructor(o: { candles: Candle[]; engine: Engine; clock: ReplayClock; market: ReplayMarket; squareOff: string; index?: number }) {
    this.candles = o.candles;
    this.engine = o.engine;
    this.clock = o.clock;
    this.market = o.market;
    this.squareOff = o.squareOff;
    this.index = o.index ?? 0;
  }

  get done(): boolean {
    return this.index >= this.candles.length;
  }

  /** Puts the clock and price back where they were, after a restart. */
  restore(): void {
    const prev = this.candles[this.index - 1];
    if (!prev) return;
    this.clock.set(candleClose(prev.ts));
    this.market.set(prev.close);
  }

  /** Plays one candle. */
  async step(): Promise<void> {
    const c = this.candles[this.index];
    if (!c) return;
    const end = candleClose(c.ts);
    await this.tick(c.ts, c.open);

    const squareOffTs = fromIst(istDate(c.ts), this.squareOff);
    if (squareOffTs >= c.ts && squareOffTs < end) {
      // D2: the 15:10 exit fills at this candle's open. Its high and low may come after 15:10, so they are not used.
      this.clock.set(squareOffTs);
      this.market.set(c.open);
      await this.engine.onTimer();
    } else {
      for (const p of this.engine.live()) {
        const long = p.side === 'BUY';
        const stopHit = long ? c.low <= p.stopPaise : c.high >= p.stopPaise;
        const targetHit = p.targetPaise !== null && (long ? c.high >= p.targetPaise : c.low <= p.targetPaise);
        // If both lie inside one candle, the stop is taken.
        if (stopHit) await this.tick(end, p.stopPaise);
        else if (targetHit) await this.tick(end, p.targetPaise!);
      }
    }
    await this.tick(end, c.close);
    this.index += 1;
    await this.engine.onCandles(SAMPLE_WATCH, this.candles.slice(0, this.index));
  }

  private async tick(ts: number, price: number): Promise<void> {
    this.clock.set(ts);
    await this.engine.onTick(SAMPLE.id, this.market.set(price));
  }
}
