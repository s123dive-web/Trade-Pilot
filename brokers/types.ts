// O6: one Broker interface. REPLAY and PAPER are simulated. LIVE is brokers/kite/orders.ts.
import type { Instrument, Mode, Side } from '../core/types.ts';

export type OrderType = 'LIMIT' | 'MARKET' | 'SL';
export type OrderStatus = 'OPEN' | 'TRIGGER_PENDING' | 'COMPLETE' | 'CANCELLED' | 'REJECTED';

export interface OrderRequest {
  /** Unique, at most 20 letters and digits. Stored before the request is sent. */
  tag: string;
  instrument: Instrument;
  side: Side;
  qty: number;
  type: OrderType;
  product: 'MIS';
  validity: 'DAY';
  limitPaise?: number;
  triggerPaise?: number;
  /** Required on MARKET orders (C3 item 6). */
  marketProtection?: -1;
}

export interface BrokerOrder {
  id: string;
  tag: string;
  instrumentId: string;
  side: Side;
  qty: number;
  filled: number;
  avgPaise: number;
  type: OrderType;
  status: OrderStatus;
  limitPaise: number | null;
  triggerPaise: number | null;
  updatedAt: number;
  /** Why the broker rejected it, in the broker's words. */
  message?: string | null;
}

export interface OrderChange {
  qty: number;
  triggerPaise: number;
  limitPaise: number;
}

/** The broker clearly said no. Any other error means "unknown", so look the order up by tag. */
export class OrderRejected extends Error {
  /** The order itself is fine, but not now: too many requests, or no login. */
  readonly passing: boolean;
  constructor(message: string, passing = false) {
    super(message);
    this.passing = passing;
  }
}

export interface Broker {
  readonly mode: Mode;
  placeOrder(req: OrderRequest): Promise<{ orderId: string }>;
  modifyOrder(orderId: string, change: OrderChange): Promise<void>;
  cancelOrder(orderId: string): Promise<void>;
  getOrder(orderId: string): Promise<BrokerOrder | null>;
  findByTag(tag: string): Promise<BrokerOrder | null>;
  /** Every order of today, in any state. */
  orders(): Promise<BrokerOrder[]>;
  /** Net quantity per instrument; short is negative. Flat instruments are left out. */
  positions(): Promise<{ instrumentId: string; qty: number }[]>;
  /** In paise. null means unknown. */
  availableMargin(): Promise<number | null>;
}

export const isTerminal = (s: OrderStatus): boolean => s === 'COMPLETE' || s === 'CANCELLED' || s === 'REJECTED';
