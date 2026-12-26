// O6: a LIVE restart rebuilds from the broker, on the mock Kite. All prices are made-up.
import { describe, expect, it, vi } from 'vitest';
import { closedPosition, liveServer } from '../fixtures/live.ts';
import { closers, inTrade, orders, signal, start, WAIT } from '../fixtures/live-steps.ts';

describe('O6 restart', () => {
  it('the entry filled while the server was down: the first order after the restart is its stop-loss', async () => {
    const s = await start();
    s.kite.state.autoFill = false;
    await signal(s);
    await vi.waitFor(() => expect(s.kite.state.orders).toHaveLength(1), WAIT);
    // stop() without closing the mock or the database, as a crash would leave them.
    const { kite, db } = s;
    await s.rt.stop();
    kite.fillOrder(kite.state.orders[0]!, 32, 152407);
    const before = kite.requests.length;
    const again = await liveServer({ at: '13:46', kite, db, ready: false });
    closers.push(again.close);
    expect(again.rt.currentMode().mode).toBe('LIVE');
    expect(orders(again)).toEqual(['LIMIT BUY 32 COMPLETE', 'SL SELL 32 TRIGGER PENDING']);
    const calls = kite.requests.slice(before).map((r) => `${r.method} ${r.path}`);
    expect(calls.indexOf('GET /orders')).toBeLessThan(calls.indexOf('POST /orders/regular'));
    expect(again.rt.state().open).toMatchObject([{ state: 'OPEN', qty: 32 }]);
  }, 30_000);
  it('the stop-loss order vanished while the server was down: it is placed again', async () => {
    const s = await inTrade();
    const { kite, db } = s;
    await s.rt.stop();
    kite.state.orders[1]!.status = 'CANCELLED';
    const again = await liveServer({ at: '13:46', kite, db, ready: false });
    closers.push(again.close);
    expect(orders(again)).toEqual(['LIMIT BUY 32 COMPLETE', 'SL SELL 32 CANCELLED', 'SL SELL 32 TRIGGER PENDING']);
  }, 30_000);
  it('without a Zerodha login the open position shows a red warning, and the login is followed by the stop-loss order first', async () => {
    const s = await inTrade();
    const { kite, db } = s;
    await s.rt.stop();
    kite.state.orders[1]!.status = 'CANCELLED';
    const again = await liveServer({ at: '13:46', kite, db, ready: false, env: { DATA_KEY: Buffer.alloc(32, 7).toString('base64') } }); // the stored session cannot be read
    closers.push(again.close);
    await again.step();
    expect(orders(again)).toHaveLength(2);
    expect(again.rt.state().conditions).toContainEqual(expect.objectContaining({ id: 'LIVE_OPEN', tone: 'bad' }));
    await again.zerodhaLogin();
    await vi.waitFor(() => expect(orders(again)).toEqual(['LIMIT BUY 32 COMPLETE', 'SL SELL 32 CANCELLED', 'SL SELL 32 TRIGGER PENDING']), WAIT);
  }, 30_000);
  it('a position from an earlier day that Zerodha already closed is not sold again, and gets no made-up result', async () => {
    const s = await liveServer({ at: '09:30' });
    closers.push(s.close);
    s.db.savePosition({ ...closedPosition(1, '2026-12-21', { mode: 'LIVE' }), state: 'OPEN', closedAt: null, exitReason: null, net: null, gross: null, charges: null, exitedQty: 0 });
    await s.step();
    await vi.waitFor(() => expect(s.db.positions('LIVE')).toMatchObject([{ state: 'UNRESOLVED', net: null }]), WAIT);
    expect(s.kite.orderCalls()).toEqual([]);
    expect(s.rt.results().live.trades).toBe(0);
    expect(s.db.journal({ mode: 'LIVE' })).toMatchObject([{ code: 'OUTSIDE', reason: expect.stringContaining('Look it up in the Kite app') }]);
  }, 30_000);
});
