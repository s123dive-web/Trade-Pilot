// LIVE from signal to exit on the mock Kite: O4 G10, O6, O7. No real order can leave this machine. All prices are made-up.
import { describe, expect, it, vi } from 'vitest';
import { istDate } from '../../core/time.ts';
import { codes, conditions, inTrade, nextCheck, orders, signal, start, WAIT } from '../fixtures/live-steps.ts';

describe('a LIVE trade', () => {
  it('O6: LIMIT entry with a stored tag, stop-loss right after the fill, protected MARKET at 15:10, flat at the end; S7: no secret in the log', async () => {
    const lines: string[] = [];
    const spy = vi.spyOn(process.stdout, 'write').mockImplementation((x) => (lines.push(String(x)), true));
    const s = await inTrade();
    const [entry, stop] = s.kite.state.orders;
    expect(entry).toMatchObject({ order_type: 'LIMIT', transaction_type: 'BUY', quantity: 32, product: 'MIS', validity: 'DAY', tag: expect.stringMatching(/^TP[0-9a-f]{18}$/) });
    const [p] = s.db.positions('LIVE');
    expect(entry!.price * 100).toBeGreaterThan(p!.entryPaise);
    expect(stop).toMatchObject({ transaction_type: 'SELL', quantity: 32, trigger_price: p!.stopPaise / 100 });
    expect(new Set(s.db.ordersFor(p!.id).map((o) => o.tag))).toEqual(new Set([entry!.tag, stop!.tag]));
    expect(s.rt.state()).toMatchObject({ mode: 'LIVE', label: 'Real money', open: [{ symbol: 'MADEUP', qty: 32, state: 'OPEN' }] });
    expect(await s.rt.switchMode('PAPER')).toMatchObject({ ok: false });
    expect(await s.rt.kiteLogout()).toMatchObject({ ok: false });

    s.kite.state.orderTrouble = (m) => (m === 'DELETE' ? (s.kite.state.orderTrouble = () => null, { status: 503, error_type: 'NetworkException' }) : null);
    s.setTime('15:10');
    await vi.waitFor(() => expect(s.rt.state().closed).toMatchObject([{ why: 'TIME', qty: 32 }]), WAIT);
    expect(orders(s)).toEqual(['LIMIT BUY 32 COMPLETE', 'SL SELL 32 CANCELLED', 'MARKET SELL 32 COMPLETE']);
    expect(s.kite.state.orders[2]!.market_protection).toBe(-1);
    await s.step();
    expect(conditions(s)).not.toContain('MISMATCH');
    expect(s.rt.results()).toMatchObject({ live: { trades: 1 }, paper: { trades: 30 } });
    // Make it log something, then look for secrets in the log and in everything the owner can read.
    s.kite.state.bookTrouble = { status: 502, error_type: 'NetworkException' };
    await nextCheck(s);
    await vi.waitFor(() => expect(lines.join('')).toContain('engine LIVE timer: step failed'), WAIT);
    spy.mockRestore();
    const shown = lines.join('') + JSON.stringify([s.rt.state(), s.db.journal({ mode: 'LIVE' })]);
    for (const secret of [...s.kite.accessTokens, s.kite.apiKey, s.kite.apiSecret, s.kite.userId]) expect(shown).not.toContain(secret);
  }, 30_000);

  it('G10: a margin that does not cover the order skips the trade, and so does an unreadable margin', async () => {
    const s = await start();
    s.kite.state.margin = 1000;
    await signal(s);
    await vi.waitFor(() => expect(codes(s)).toEqual(['G10']), WAIT);
    expect(s.kite.orderCalls()).toEqual([]);
    const blind = await start();
    blind.kite.state.margin = null as never;
    await signal(blind);
    await vi.waitFor(() => expect(codes(blind)).toEqual(['G10']), WAIT);
  }, 30_000);

  it('O6: the answer to the entry gets lost, the order is found by its tag, and nothing is sent twice', async () => {
    const s = await start();
    s.kite.state.orderTrouble = (_m, o) => (o['order_type'] === 'LIMIT' ? 'lost-after' : null);
    await signal(s);
    await vi.waitFor(() => expect(orders(s)).toEqual(['LIMIT BUY 32 COMPLETE', 'SL SELL 32 TRIGGER PENDING']), WAIT);
    expect(s.kite.orderCalls()).toEqual(['POST', 'POST']);
  }, 30_000);

  it('O6: an order Kite clearly refuses is not tried again and leaves no trade', async () => {
    const s = await start();
    s.kite.state.orderTrouble = () => ({ status: 400, error_type: 'MarginException' });
    await signal(s);
    await vi.waitFor(() => expect(codes(s)).toEqual(['TAKEN', 'ORDER']), WAIT);
    expect(s.kite.orderCalls()).toEqual(['POST']);
    expect(s.db.livePositions('LIVE')).toEqual([]);
  }, 30_000);

  it('O6 self-limit: at 100 requests the kill switch trips and no entry is sent', async () => {
    const s = await start();
    s.db.setKv(`order-requests:LIVE:${istDate(s.now())}`, 100);
    await signal(s);
    await vi.waitFor(() => expect(s.rt.state().kill).toMatchObject({ on: true, why: expect.stringContaining('100 order requests') }), WAIT);
    await s.rt.settle();
    expect(s.kite.orderCalls()).toEqual([]);
  }, 30_000);

  it('O6 kill switch: cancels the pending entry and orders it no longer tracks, but not an order the app did not place', async () => {
    const s = await start();
    s.kite.state.autoFill = false;
    await signal(s);
    await vi.waitFor(() => expect(orders(s)).toEqual(['LIMIT BUY 32 OPEN']), WAIT);
    s.kite.addOrder({ exchange: 'NSE', tradingsymbol: 'MADEUP', transaction_type: 'BUY', quantity: 7, price: 1, tag: `TP${'0'.repeat(18)}` });
    s.kite.addOrder({ exchange: 'NSE', tradingsymbol: 'MADEUP', transaction_type: 'BUY', quantity: 9, price: 1, product: 'CNC' });
    await s.rt.setKill(true);
    await vi.waitFor(() => expect(orders(s)).toEqual(['LIMIT BUY 32 CANCELLED', 'LIMIT BUY 7 CANCELLED', 'LIMIT BUY 9 OPEN']), WAIT);
    expect(s.db.livePositions('LIVE')).toEqual([]);
  }, 30_000);

  it('O6 kill switch: exits the open position at MARKET after the stop-loss order is gone', async () => {
    const s = await inTrade();
    await s.rt.setKill(true);
    await vi.waitFor(() => expect(s.rt.state().closed).toMatchObject([{ why: 'KILL' }]), WAIT);
    expect(orders(s)).toEqual(['LIMIT BUY 32 COMPLETE', 'SL SELL 32 CANCELLED', 'MARKET SELL 32 COMPLETE']);
    expect(s.kite.orderCalls()).toEqual(['POST', 'POST', 'DELETE', 'POST']);
  }, 30_000);

  it('O7: if a gate item stops being true with a trade open, new entries stop and the exit still works', async () => {
    const s = await inTrade();
    s.rt.changeSetting('server', { static_ip: '198.51.100.9' });
    expect(s.rt.state().conditions).toMatchObject([{ id: 'ADDRESS_WRONG' }, { id: 'LIVE_BLOCKED', next: expect.stringContaining('L5') }]);
    s.setTime('15:10');
    await vi.waitFor(() => expect(s.rt.state().closed).toMatchObject([{ why: 'TIME' }]), WAIT);
  }, 30_000);
  it('O7: with an item missing at the signal, the trade is skipped with that reason', async () => {
    const s = await start();
    s.rt.changeSetting('server', { static_ip: '' });
    await signal(s);
    await vi.waitFor(() => expect(codes(s)).toEqual(['LIVE']), WAIT);
    expect(s.db.journal({ mode: 'LIVE' })[0]!.reason).toContain('L5');
    expect(s.kite.orderCalls()).toEqual([]);
  }, 30_000);
});
