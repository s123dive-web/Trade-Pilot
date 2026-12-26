// P7 fault tests: the answer to a real order gets lost, on the mock Kite. All prices are made-up.
import { describe, expect, it, vi } from 'vitest';
import { liveServer } from '../fixtures/live.ts';
import { closers, conditions, FLAT, inTrade, isStop, nextCheck, orders, PROTECTED, signal, start, trouble, WAIT } from '../fixtures/live-steps.ts';

describe('an order answer gets lost', () => {
  it('stop-loss order placed, answer lost: found by its tag, and only one exists', async () => {
    const s = await start();
    trouble(s, 1, 'lost-after', isStop);
    await signal(s);
    await vi.waitFor(() => expect(orders(s)).toEqual(PROTECTED), WAIT);
    await nextCheck(s);
    await s.step();
    expect(orders(s)).toEqual(PROTECTED);
    expect(conditions(s)).not.toContain('MISMATCH');
  }, 30_000);
  it('stop-loss request never arrived: looked up for 10 seconds, then placed once', async () => {
    const s = await start();
    trouble(s, 1, 'lost-before', isStop);
    await signal(s);
    await vi.waitFor(() => expect(s.kite.orderCalls()).toEqual(['POST', 'POST']), WAIT);
    await s.rt.settle();
    s.advance(9_000);
    await s.step();
    expect(orders(s)).toEqual(['LIMIT BUY 32 COMPLETE']);
    s.advance(2_000);
    await vi.waitFor(() => expect(orders(s)).toEqual(PROTECTED), WAIT);
  }, 30_000);
  it('exit order placed, answer lost: found by its tag, and nothing is sold twice', async () => {
    const s = await inTrade();
    trouble(s, 1, 'lost-after', (m, t) => m === 'POST' && t === 'MARKET');
    s.setTime('15:10');
    await vi.waitFor(() => expect(s.rt.state().closed).toMatchObject([{ why: 'TIME', qty: 32 }]), WAIT);
    expect(orders(s)).toEqual(FLAT);
  }, 30_000);
  it('cancel carried out, answer lost: the exit follows and nothing is sold twice', async () => {
    const s = await inTrade();
    trouble(s, 1, 'lost-after', (m) => m === 'DELETE');
    s.setTime('15:10');
    await vi.waitFor(() => expect(s.rt.state().closed).toMatchObject([{ why: 'TIME', qty: 32 }]), WAIT);
    expect(orders(s)).toEqual(FLAT);
  }, 30_000);
});

it('restart in the middle of an exit, with the stop-loss order already gone: the exit is sent once', async () => {
  const s = await inTrade();
  s.kite.state.autoFill = false;
  s.setTime('15:10');
  await vi.waitFor(() => expect(orders(s)).toEqual(['LIMIT BUY 32 COMPLETE', 'SL SELL 32 CANCELLED', 'MARKET SELL 32 OPEN']), WAIT);
  const { kite, db } = s;
  await s.rt.stop();
  kite.fillOrder(kite.state.orders[2]!, 32, 152400);
  const again = await liveServer({ at: '15:11', kite, db, ready: false });
  closers.push(again.close);
  await vi.waitFor(() => expect(again.rt.state().closed).toMatchObject([{ why: 'TIME', qty: 32, exit: 152400 }]), WAIT);
  expect(orders(again)).toEqual(FLAT);
}, 30_000);
