// O6 ReplayBroker: orders fill at the current sample price, with bid = ask = last price.
import type { Quote } from '../core/types.ts';
import { SimBroker, type SimBookStore } from './sim.ts';
import type { BrokerOrder } from './types.ts';

export class ReplayBroker extends SimBroker {
  private readonly last = new Map<string, Quote>();

  constructor(store: SimBookStore, now: () => number) {
    super('REPLAY', store, now);
  }

  override onTick(instrumentId: string, q: Quote): void {
    this.last.set(instrumentId, q);
    super.onTick(instrumentId, q);
  }

  protected afterPlace(o: BrokerOrder): void {
    const q = this.last.get(o.instrumentId);
    if (q && o.type !== 'SL') this.fill(o, q.ltp);
  }

  protected react(o: BrokerOrder, q: Quote): void {
    if (o.type !== 'SL') this.fill(o, q.ltp);
    // The driver sends a tick at exactly the stop price, or at the open when the candle opens beyond it (D12).
    else if (this.isTriggered(o, q)) this.fill(o, q.ltp);
  }
}
