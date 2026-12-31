// The real order side of Kite Connect v3. Everything here can move real money.
// Only server/live.ts may import this file (S10). A test fails if any other file does.
import { toPaise } from '../../core/money.ts';
import { maskClientId } from '../../core/refusal.ts';
import { fromIst } from '../../core/time.ts';
import { OrderRejected, type Broker, type BrokerOrder, type OrderChange, type OrderRequest, type OrderStatus, type OrderType } from '../types.ts';
import { isObject, KiteError, type KiteHttp } from './http.ts';

/** One look at the order book serves every question asked in the next moment. Our own requests end it early. */
const FRESH_MS = 1000;
const ORDER_TIMEOUT_MS = 10_000;
const PRODUCT = 'MIS';
const TYPES: Record<string, OrderType> = { LIMIT: 'LIMIT', MARKET: 'MARKET', SL: 'SL', 'SL-M': 'SL' };

const rupees = (paise: number): string => (paise / 100).toFixed(2);

/**
 * Kite passes an order through several interim statuses ("VALIDATION PENDING", "OPEN PENDING" and so on).
 * Only the three end states count as finished. A stop-loss counts as triggered only once it says OPEN.
 */
export function readStatus(status: string, type: OrderType): OrderStatus {
  if (status === 'COMPLETE' || status === 'CANCELLED' || status === 'REJECTED') return status;
  return type === 'SL' && status !== 'OPEN' ? 'TRIGGER_PENDING' : 'OPEN';
}

const whole = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0;
const money = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;
const text = (v: unknown): v is string => typeof v === 'string' && v !== '';

/** One row of GET /orders. Throws when it is not readable: a guess about a real order is never safe. */
export function readOrder(r: unknown): BrokerOrder {
  if (isObject(r)) {
    const { order_id: id, exchange, tradingsymbol, transaction_type: side, quantity, filled_quantity: filled, average_price: avg, price, trigger_price: trigger, status, tag } = r;
    const type = TYPES[String(r['order_type'])];
    const at = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})$/.exec(String(r['order_timestamp']));
    if (text(id) && text(exchange) && text(tradingsymbol) && text(status) && (side === 'BUY' || side === 'SELL') && type && at && whole(quantity) && whole(filled) && filled <= quantity && money(avg) && money(price) && money(trigger) && (filled === 0 || avg > 0)) {
      return {
        id, tag: text(tag) ? tag : '', instrumentId: `${exchange}:${tradingsymbol}`, side, qty: quantity, filled, avgPaise: toPaise(avg), type, status: readStatus(status, type),
        limitPaise: price > 0 ? toPaise(price) : null, triggerPaise: trigger > 0 ? toPaise(trigger) : null, updatedAt: fromIst(at[1]!, at[2]!),
        message: text(r['status_message']) ? maskClientId(r['status_message']).slice(0, 500) : null,
      };
    }
  }
  throw new KiteError('DATA', 'An order from Kite was not readable');
}

export interface KiteBrokerDeps {
  http: KiteHttp;
  accessToken: () => string | null;
  /** Kite no longer accepts the token. */
  onRefused: () => void;
  /** Runs before every new order. Throws OrderRejected to stop it. */
  allow: (req: OrderRequest) => void;
}
type Net = { instrumentId: string; qty: number }[];

export class KiteBroker implements Broker {
  readonly mode = 'LIVE' as const;
  private readonly d: KiteBrokerDeps;
  private readonly seen = new Map<string, { at: number; answer: Promise<unknown> }>();

  constructor(d: KiteBrokerDeps) {
    this.d = d;
  }

  // ---- writes ----

  async placeOrder(req: OrderRequest): Promise<{ orderId: string }> {
    this.d.allow(req);
    if (!/^[A-Za-z0-9]{1,20}$/.test(req.tag)) throw new OrderRejected('tag must be 1 to 20 letters or digits');
    if (!whole(req.qty) || req.qty < 1 || req.qty % req.instrument.lotSize !== 0) throw new OrderRejected('quantity must be a whole number of lots');
    if (req.type === 'MARKET' && req.marketProtection !== -1) throw new OrderRejected('MARKET needs market protection');
    if (req.type !== 'MARKET' && !req.limitPaise) throw new OrderRejected('limit price missing');
    if (req.type === 'SL' && !req.triggerPaise) throw new OrderRejected('trigger price missing');
    return {
      orderId: await this.write('POST', '/orders/regular', {
        tradingsymbol: req.instrument.symbol, exchange: req.instrument.exchange, transaction_type: req.side, order_type: req.type, quantity: String(req.qty),
        product: PRODUCT, validity: 'DAY', tag: req.tag,
        ...(req.type === 'MARKET' ? { market_protection: '-1' } : { price: rupees(req.limitPaise!) }),
        ...(req.type === 'SL' ? { trigger_price: rupees(req.triggerPaise!) } : {}),
      }),
    };
  }
  /** Only stop-loss orders are ever changed. */
  async modifyOrder(orderId: string, change: OrderChange): Promise<void> {
    await this.write('PUT', `/orders/regular/${encodeURIComponent(orderId)}`, {
      order_type: 'SL', quantity: String(change.qty), price: rupees(change.limitPaise), trigger_price: rupees(change.triggerPaise), validity: 'DAY',
    });
  }
  async cancelOrder(orderId: string): Promise<void> {
    await this.write('DELETE', `/orders/regular/${encodeURIComponent(orderId)}`);
  }

  // ---- reads ----

  /** Today's intraday orders, the app's own and any others. Other products are the owner's business. */
  orders(): Promise<BrokerOrder[]> {
    return this.read('/orders', (data) => this.mis(data).map(readOrder));
  }
  async getOrder(orderId: string): Promise<BrokerOrder | null> {
    return (await this.orders()).find((o) => o.id === orderId) ?? null;
  }
  async findByTag(tag: string): Promise<BrokerOrder | null> {
    return (await this.orders()).find((o) => o.tag === tag) ?? null;
  }
  positions(): Promise<Net> {
    return this.read('/portfolio/positions', (data) =>
      this.mis(isObject(data) ? data['net'] : null).flatMap((p) => {
        const { exchange, tradingsymbol, quantity } = p;
        if (!text(exchange) || !text(tradingsymbol) || !Number.isInteger(quantity)) throw new KiteError('DATA', 'A position from Kite was not readable');
        return quantity === 0 ? [] : [{ instrumentId: `${exchange}:${tradingsymbol}`, qty: quantity as number }];
      }),
    );
  }
  availableMargin(): Promise<number | null> {
    return this.read('/user/margins', (data) => {
      const equity = isObject(data) ? data['equity'] : null;
      const net = isObject(equity) && equity['enabled'] === true ? equity['net'] : null;
      return typeof net === 'number' && Number.isFinite(net) ? toPaise(net) : null;
    });
  }
  /** Something changed at the broker, so the next read must be a new one. */
  forget(): void {
    this.seen.clear();
  }

  // ---- plumbing ----

  private mis(rows: unknown): Record<string, unknown>[] {
    if (!Array.isArray(rows) || !rows.every((r) => isObject(r) && text(r['product']))) throw new KiteError('DATA', 'The list from Kite was not readable');
    return rows.filter((r: Record<string, unknown>) => r['product'] === PRODUCT);
  }
  private headers(): Record<string, string> {
    const token = this.d.accessToken();
    if (!token) throw new KiteError('TOKEN', 'there is no Zerodha login for today');
    return this.d.http.auth(token);
  }
  private watch(err: unknown): never {
    if (err instanceof KiteError && err.kind === 'TOKEN') this.d.onRefused();
    throw err;
  }

  private read<T>(path: string, parse: (data: unknown) => T): Promise<T> {
    // performance.now(), so a clock change on the server cannot make an old answer look new.
    const have = this.seen.get(path);
    if (have && performance.now() - have.at < FRESH_MS) return have.answer as Promise<T>;
    const mine = {
      at: performance.now(),
      answer: (async () => parse(await this.d.http.json(await this.d.http.send(path, { headers: this.headers() }, ORDER_TIMEOUT_MS))))().catch((err: unknown) => {
        if (this.seen.get(path) === mine) this.seen.delete(path);
        return this.watch(err);
      }),
    };
    this.seen.set(path, mine);
    return mine.answer;
  }

  /**
   * Sends one order request and returns the order ID.
   * OrderRejected means Kite clearly said no, so nothing was placed. Any other error means nobody knows, so the caller looks the order up by its tag.
   */
  private async write(method: 'POST' | 'PUT' | 'DELETE', path: string, fields?: Record<string, string>): Promise<string> {
    try {
      const data = await this.d.http.json(await this.d.http.send(path, { method, headers: this.headers(), ...(fields ? { body: new URLSearchParams(fields) } : {}) }, ORDER_TIMEOUT_MS));
      if (!isObject(data) || !text(data['order_id'])) throw new KiteError('DATA', 'The answer had no order ID');
      return data['order_id'];
    } catch (err) {
      if (err instanceof KiteError && ['REFUSED', 'RATE', 'TOKEN'].includes(err.kind)) {
        if (err.kind === 'TOKEN') this.d.onRefused();
        throw new OrderRejected(err.message, err.kind !== 'REFUSED');
      }
      throw err;
    } finally {
      this.forget();
    }
  }
}
