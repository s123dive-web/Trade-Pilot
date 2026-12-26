// O6 PaperBroker: virtual money on live prices. Fills at the next tick's ask for buys and bid for sells.
// This class has no network access, so it cannot send a real order.
import type { Quote } from '../core/types.ts';
import { SimBroker, type SimBookStore } from './sim.ts';
import type { BrokerOrder } from './types.ts';

export class PaperBroker extends SimBroker {
  constructor(store: SimBookStore, now: () => number) {
    super('PAPER', store, now);
  }

  protected afterPlace(): void {
    // Nothing: a new order waits for the next tick.
  }

  protected react(o: BrokerOrder, q: Quote): void {
    if (o.status === 'TRIGGER_PENDING') {
      // Once triggered it becomes a limit order, which waits for the next tick like any other.
      if (this.isTriggered(o, q)) this.save({ ...o, status: 'OPEN', updatedAt: this.now() });
      return;
    }
    const price = o.side === 'BUY' ? q.ask : q.bid;
    if (!price) return;
    const withinLimit = o.limitPaise === null || (o.side === 'BUY' ? price <= o.limitPaise : price >= o.limitPaise);
    if (withinLimit) this.fill(o, price);
  }
}
