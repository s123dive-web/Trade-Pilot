// O6 PaperBroker: virtual money on live prices. Fills at the next tick's ask for buys and bid for sells,
// and never more than the quantity shown on offer there (D61).
// This class has no network access, so it cannot send a real order.
import type { Depth, Quote } from '../core/types.ts';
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
    const left = o.qty - o.filled;
    // Without the quantities on offer, everything is taken to be there at the best price.
    const levels: Depth = (o.side === 'BUY' ? q.asks : q.bids) ?? [[price, left]];
    let qty = 0;
    let value = 0;
    for (const [paise, offered] of levels) {
      const withinLimit = o.limitPaise === null || (o.side === 'BUY' ? paise <= o.limitPaise : paise >= o.limitPaise);
      if (!withinLimit || qty === left) break;
      const take = Math.min(left - qty, offered);
      qty += take;
      value += take * paise;
    }
    // The rest waits for the next tick, which shows what is on offer then.
    if (qty > 0) this.fill(o, value / qty, qty);
  }
}
