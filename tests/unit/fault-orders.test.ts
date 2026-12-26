// P7 fault tests around real orders, on the mock Kite: 429, a login that dies, repeated postbacks. All prices are made-up.
import { describe, expect, it, vi } from 'vitest';
import { codes, conditions, FLAT, inTrade, isStop, nextCheck, NO_LOGIN, orders, PROTECTED, signal, start, TOO_FAST, trouble, WAIT, type Live } from '../fixtures/live-steps.ts';

describe('429: too many requests', () => {
  it('on the entry: no trade, and it is not sent again', async () => {
    const s = await start();
    trouble(s, 1, TOO_FAST, () => true);
    await signal(s);
    await vi.waitFor(() => expect(codes(s)).toEqual(['TAKEN', 'ORDER']), WAIT);
    expect(s.kite.orderCalls()).toEqual(['POST']);
  }, 30_000);
  it('three times on the stop-loss order: tried again until it stands, and the kill switch stays off', async () => {
    const s = await start();
    trouble(s, 3, TOO_FAST, isStop);
    await signal(s);
    const from = Date.now();
    await vi.waitFor(() => expect(orders(s)).toEqual(PROTECTED), WAIT);
    // One a second, whatever the number of ticks, so a long spell cannot use up the day's requests.
    expect(Date.now() - from).toBeGreaterThan(2_500);
    expect(s.kite.orderCalls()).toHaveLength(5);
    expect(s.rt.state().kill.on).toBe(false);
  }, 30_000);
  it('on a change of the stop-loss order: the standing order is kept, not cancelled, and changed later', async () => {
    const s = await start();
    s.kite.state.autoFill = false;
    await signal(s);
    await vi.waitFor(() => expect(orders(s)).toEqual(['LIMIT BUY 32 OPEN']), WAIT);
    s.kite.fillOrder(s.kite.state.orders[0]!, 10, 152407);
    await vi.waitFor(() => expect(orders(s)[1]).toBe('SL SELL 10 TRIGGER PENDING'), WAIT);
    trouble(s, 2, TOO_FAST, (m) => m === 'PUT');
    s.kite.fillOrder(s.kite.state.orders[0]!, 22, 152407);
    await vi.waitFor(() => expect(orders(s)).toEqual(PROTECTED), WAIT);
    expect(s.kite.orderCalls()).not.toContain('DELETE');
  }, 30_000);
  it('on the exit: tried again until the position is closed', async () => {
    const s = await inTrade();
    trouble(s, 1, TOO_FAST, (m, t) => m === 'POST' && t === 'MARKET');
    s.setTime('15:10');
    await vi.waitFor(() => expect(s.rt.state().closed).toMatchObject([{ why: 'TIME', qty: 32 }]), { timeout: 12_000 });
    expect(orders(s)).toEqual(FLAT);
  }, 30_000);
  it('on reading the order book: no new trade while it lasts, and the reason is written down', async () => {
    const s = await start({ at: '13:35' });
    s.kite.state.bookTrouble = TOO_FAST;
    await nextCheck(s);
    await signal(s); // 9 minutes later, so the last good comparison is over 3 minutes old
    await vi.waitFor(() => expect(codes(s)).toEqual(['MISMATCH']), WAIT);
    expect(s.db.journal({ mode: 'LIVE' })[0]!.reason).toContain('last 3 minutes');
    expect(s.kite.orderCalls()).toEqual([]);
  }, 30_000);
});

describe('the Zerodha login dies in the middle of the day', () => {
  it('with a trade open: a red warning, no order while logged out, the stop-loss order stays, and a new login carries on', async () => {
    const s = await inTrade();
    s.kite.accessTokens.clear();
    await vi.waitFor(() => expect(conditions(s)).toEqual(expect.arrayContaining(['LIVE_OPEN', 'NEEDS_LOGIN'])), WAIT);
    expect(s.db.getKv('kite-session')).toBeNull();
    const calls = s.kite.orderCalls().length;
    s.setTime('15:10');
    await s.step();
    expect(s.kite.orderCalls()).toHaveLength(calls);
    expect(orders(s)).toEqual(PROTECTED);
    await s.zerodhaLogin();
    await vi.waitFor(() => expect(s.rt.state().closed).toMatchObject([{ why: 'TIME', qty: 32 }]), WAIT);
    expect(orders(s)).toEqual(FLAT);
    expect(conditions(s)).not.toContain('LIVE_OPEN');
  }, 30_000);
  it('just as the stop-loss order is sent: it is the first order after the new login, and the kill switch stays off', async () => {
    const s = await start();
    s.kite.state.orderTrouble = (m, o) => (isStop(m, o['order_type']) ? (s.kite.accessTokens.clear(), NO_LOGIN) : null);
    await signal(s);
    await vi.waitFor(() => expect(conditions(s)).toContain('LIVE_OPEN'), WAIT);
    s.kite.state.orderTrouble = () => null;
    await s.zerodhaLogin();
    await vi.waitFor(() => expect(orders(s)).toEqual(PROTECTED), WAIT);
    expect(s.rt.state().kill.on).toBe(false);
  }, 30_000);
});

describe('repeated and late messages', () => {
  it('the same postback ten times, and an old one after the trade is over, change nothing', async () => {
    const s = await inTrade();
    const send = async (o: Live['kite']['state']['orders'][number]) =>
      expect((await s.app.inject({ method: 'POST', url: '/kite/postback', payload: JSON.stringify(s.kite.postback(o)), headers: { 'content-type': 'application/json' } })).statusCode).toBe(200);
    const [entry] = s.kite.state.orders;
    const before = s.kite.orderCalls().length;
    await Promise.all(Array.from({ length: 10 }, () => send(entry!)));
    await s.step();
    expect(s.kite.orderCalls()).toHaveLength(before);
    expect(s.rt.state().open).toMatchObject([{ qty: 32 }]);
    expect(orders(s)).toEqual(PROTECTED);

    s.setTime('15:10');
    await vi.waitFor(() => expect(s.rt.state().closed).toHaveLength(1), WAIT);
    const [closed] = s.db.positions('LIVE');
    await send(entry!);
    await s.step();
    expect(s.db.positions('LIVE')).toEqual([closed]);
    expect(orders(s)).toEqual(FLAT);
  }, 30_000);
});
