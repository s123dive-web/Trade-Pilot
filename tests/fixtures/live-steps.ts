// Steps shared by the LIVE tests, on the mock Kite. All prices are made-up.
import { afterEach, expect, vi } from 'vitest';
import { liveServer } from './live.ts';

export type Live = Awaited<ReturnType<typeof liveServer>>;
/** Closed after each test. */
export const closers: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const c of closers.splice(0)) await c().catch(() => undefined);
});
export const WAIT = { timeout: 8000, interval: 20 };
export const start = async (o: Parameters<typeof liveServer>[0] = {}): Promise<Live> => {
  const s = await liveServer(o);
  closers.push(s.close);
  expect(await s.goLive()).toEqual({ ok: true });
  await s.step();
  await vi.waitFor(() => expect(s.kite.subscribed.get(111)).toBe('full'), WAIT);
  return s;
};
/** The 13:30 candle closes with a LONG signal. */
export const signal = async (s: Live) => {
  s.setTime('13:45');
  s.advance(5000);
  await s.step();
};
/** In a trade: 32 bought, stop-loss order resting at the broker. */
export const inTrade = async (o: Parameters<typeof liveServer>[0] = {}): Promise<Live> => {
  const s = await start(o);
  await signal(s);
  await vi.waitFor(() => expect(s.kite.state.orders).toMatchObject([{ status: 'COMPLETE' }, { order_type: 'SL', status: 'TRIGGER PENDING' }]), WAIT);
  await s.rt.settle();
  return s;
};
/** Moves past the next 60-second comparison. The short wait lets the last look at the broker's lists grow old first. */
export const nextCheck = async (s: Live) => {
  await new Promise((r) => setTimeout(r, 1200));
  s.advance(60_000);
};
export const orders = (s: Live) => s.kite.state.orders.map((o) => `${o.order_type} ${o.transaction_type} ${o.quantity} ${o.status}`);
export const conditions = (s: Live) => s.rt.state().conditions.map((c) => c.id);
export const codes = (s: Live) => s.db.journal({ mode: 'LIVE' }).map((r) => r.code ?? r.kind).reverse();

// ---- faults ----

export const TOO_FAST = { status: 429, error_type: 'NetworkException' };
export const NO_LOGIN = { status: 403, error_type: 'TokenException' };
/** Trouble for the first `times` requests that match, then none. */
export const trouble = (s: Live, times: number, what: ReturnType<Live['kite']['state']['orderTrouble']>, match: (method: string, type: string | undefined) => boolean) => {
  let left = times;
  s.kite.state.orderTrouble = (m, o) => (match(m, o['order_type']) && left-- > 0 ? what : null);
};
export const isStop = (m: string, t: string | undefined) => m === 'POST' && t === 'SL';
export const PROTECTED = ['LIMIT BUY 32 COMPLETE', 'SL SELL 32 TRIGGER PENDING'];
export const FLAT = ['LIMIT BUY 32 COMPLETE', 'SL SELL 32 CANCELLED', 'MARKET SELL 32 COMPLETE'];
