// The simulated order book that REPLAY and PAPER share.
import type { Mode, Quote } from '../core/types.ts';
import { isTerminal, OrderRejected, type Broker, type BrokerOrder, type OrderChange, type OrderRequest } from './types.ts';

/** Keeps the simulated book across a restart, as a real broker would. */
export interface SimBookStore {
  loadSimOrders(mode: Mode): BrokerOrder[];
  saveSimOrder(mode: Mode, order: BrokerOrder): void;
}

export abstract class SimBroker implements Broker {
  readonly mode: Mode;
  protected readonly now: () => number;
  private readonly store: SimBookStore;
  private readonly book = new Map<string, BrokerOrder>();
  private seq: number;

  constructor(mode: Mode, store: SimBookStore, now: () => number) {
    this.mode = mode;
    this.store = store;
    this.now = now;
    for (const o of store.loadSimOrders(mode)) this.book.set(o.id, o);
    this.seq = this.book.size;
  }

  async placeOrder(req: OrderRequest): Promise<{ orderId: string }> {
    if (!/^[A-Za-z0-9]{1,20}$/.test(req.tag)) throw new OrderRejected('tag must be 1 to 20 letters or digits');
    if (!Number.isInteger(req.qty) || req.qty < 1) throw new OrderRejected('quantity must be a whole number above 0');
    if (req.type === 'MARKET' && req.marketProtection !== -1) throw new OrderRejected('MARKET needs market protection');
    if (req.type !== 'MARKET' && !req.limitPaise) throw new OrderRejected('limit price missing');
    if (req.type === 'SL' && !req.triggerPaise) throw new OrderRejected('trigger price missing');
    this.seq += 1;
    const order: BrokerOrder = {
      id: `${this.mode}-${this.seq}`,
      tag: req.tag,
      instrumentId: req.instrument.id,
      side: req.side,
      qty: req.qty,
      filled: 0,
      avgPaise: 0,
      type: req.type,
      status: req.type === 'SL' ? 'TRIGGER_PENDING' : 'OPEN',
      limitPaise: req.limitPaise ?? null,
      triggerPaise: req.triggerPaise ?? null,
      updatedAt: this.now(),
    };
    this.save(order);
    this.afterPlace(order);
    return { orderId: order.id };
  }

  async modifyOrder(orderId: string, change: OrderChange): Promise<void> {
    const o = this.book.get(orderId);
    if (!o || isTerminal(o.status)) throw new OrderRejected('order is not open');
    this.save({ ...o, ...change, updatedAt: this.now() });
  }

  async cancelOrder(orderId: string): Promise<void> {
    const o = this.book.get(orderId);
    if (!o || isTerminal(o.status)) throw new OrderRejected('order is not open');
    this.save({ ...o, status: 'CANCELLED', updatedAt: this.now() });
  }

  async getOrder(orderId: string): Promise<BrokerOrder | null> {
    return this.book.get(orderId) ?? null;
  }
  async findByTag(tag: string): Promise<BrokerOrder | null> {
    return [...this.book.values()].find((o) => o.tag === tag) ?? null;
  }
  async orders(): Promise<BrokerOrder[]> {
    return [...this.book.values()];
  }
  async positions(): Promise<{ instrumentId: string; qty: number }[]> {
    const net = new Map<string, number>();
    for (const o of this.book.values()) net.set(o.instrumentId, (net.get(o.instrumentId) ?? 0) + (o.side === 'BUY' ? o.filled : -o.filled));
    return [...net].filter(([, qty]) => qty !== 0).map(([instrumentId, qty]) => ({ instrumentId, qty }));
  }
  async availableMargin(): Promise<number | null> {
    return null;
  }

  /** Feed one tick. Only orders that were already in the book can react to it. */
  onTick(instrumentId: string, q: Quote): void {
    for (const o of [...this.book.values()]) {
      if (o.instrumentId === instrumentId && !isTerminal(o.status)) this.react(o, q);
    }
  }

  protected abstract afterPlace(order: BrokerOrder): void;
  protected abstract react(order: BrokerOrder, q: Quote): void;

  protected isTriggered(o: BrokerOrder, q: Quote): boolean {
    return o.side === 'SELL' ? q.ltp <= o.triggerPaise! : q.ltp >= o.triggerPaise!;
  }
  protected fill(o: BrokerOrder, pricePaise: number, qty = o.qty - o.filled): void {
    const filled = o.filled + qty;
    const avgPaise = Math.round((o.avgPaise * o.filled + pricePaise * qty) / filled);
    this.save({ ...o, filled, avgPaise, status: filled >= o.qty ? 'COMPLETE' : o.status, updatedAt: this.now() });
  }
  protected save(o: BrokerOrder): void {
    this.book.set(o.id, o);
    this.store.saveSimOrder(this.mode, o);
  }
}
