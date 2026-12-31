import { describe, expect, it } from 'vitest';
import { OrderRejected } from '../../brokers/types.ts';
import { MINUTE } from '../../core/time.ts';
import { moveTo } from '../../engine/position.ts';
import { candlesToSignal, HandBroker, NIFTY, NIFTY_WATCH, paperRig, STOCK, STOCK_WATCH, openOrders } from '../fixtures/harness.ts';
import type { Instrument } from '../../core/types.ts';

const PRICE = 152400;
async function enter(broker?: HandBroker) {
  const rig = paperRig(broker ? { broker } : {});
  await rig.tick(STOCK.id, PRICE, 5);
  await rig.engine.onCandles(STOCK_WATCH, candlesToSignal(0));
  return rig;
}
const only = (rig: Awaited<ReturnType<typeof enter>>) => rig.db.positions('PAPER')[0]!;

describe('O6 PaperBroker', () => {
  it('fills at the next tick, at the ask, and places the stop-loss order at once', async () => {
    const rig = await enter();
    expect(only(rig).state).toBe('ENTRY_PENDING');
    await rig.tick(STOCK.id, PRICE + 50, 5);
    expect(only(rig)).toMatchObject({ state: 'OPEN', filledQty: 32, entryPaise: PRICE + 50 });
    expect(await openOrders(rig.broker)).toMatchObject([{ type: 'SL', side: 'SELL', qty: 32, triggerPaise: only(rig).stopPaise }]);
  });
  it('sells at the bid, and exits at the target only after the stop-loss order is cancelled', async () => {
    const rig = await enter();
    await rig.tick(STOCK.id, PRICE, 5);
    const target = only(rig).targetPaise!;
    await rig.tick(STOCK.id, target, 5);
    expect(only(rig).state).toBe('EXITING');
    await rig.tick(STOCK.id, target + 10, 5);
    expect(only(rig)).toMatchObject({ state: 'CLOSED', exitReason: 'TARGET', exitPaise: target + 5 });
    expect(await openOrders(rig.broker)).toEqual([]);
  });
  it('the stop-loss order triggers and fills on the next tick', async () => {
    const rig = await enter();
    await rig.tick(STOCK.id, PRICE, 5);
    const { stopPaise } = only(rig);
    await rig.tick(STOCK.id, stopPaise, 5);
    await rig.tick(STOCK.id, stopPaise - 10, 5);
    expect(only(rig)).toMatchObject({ state: 'CLOSED', exitReason: 'STOP', exitPaise: stopPaise - 15 });
  });
  it('D6: a stop that triggers but cannot fill turns into an exit at the current price', async () => {
    const rig = await enter();
    await rig.tick(STOCK.id, PRICE, 5);
    await rig.tick(STOCK.id, 148000, 5); // far through the stop limit
    await rig.tick(STOCK.id, 148000, 5);
    expect(only(rig).state).toBe('OPEN');
    await rig.wait(31_000);
    await rig.tick(STOCK.id, 148000, 5); // a fresh price first (D44)
    await rig.tick(STOCK.id, 147950, 5);
    expect(only(rig)).toMatchObject({ state: 'CLOSED', exitReason: 'STOP', exitPaise: 147945 });
  });
  it('an unfilled entry is cancelled after 30 seconds and logged as not filled', async () => {
    const rig = await enter();
    await rig.wait(29_000);
    expect(only(rig).state).toBe('ENTRY_PENDING');
    await rig.wait(1_000);
    expect(only(rig).state).toBe('NOT_FILLED');
    expect(rig.db.journal({ mode: 'PAPER' })[0]).toMatchObject({ kind: 'NOT_FILLED', reason: expect.stringContaining('not filled') });
  });
  it('G8: at 15:10 everything is closed with a protected MARKET order and nothing is left open', async () => {
    const rig = await enter();
    await rig.tick(STOCK.id, PRICE, 5);
    rig.setTime('15:09');
    await rig.engine.onTimer();
    expect(only(rig).state).toBe('OPEN');
    rig.setTime('15:10');
    await rig.engine.onTimer();
    expect(await openOrders(rig.broker)).toMatchObject([{ type: 'MARKET' }]);
    await rig.tick(STOCK.id, PRICE, 5);
    expect(only(rig)).toMatchObject({ state: 'CLOSED', exitReason: 'TIME' });
  });
  it('G9 and G6 skip on stale or missing prices', async () => {
    const rig = paperRig();
    await rig.tick(STOCK.id, PRICE, 5);
    await rig.wait(5_000);
    await rig.engine.onCandles(STOCK_WATCH, candlesToSignal(0));
    const bare = paperRig();
    await bare.engine.onCandles(STOCK_WATCH, candlesToSignal(0));
    expect([rig, bare].map((r) => r.db.journal({ mode: 'PAPER' })[0]!.code)).toEqual(['G9', 'G6']);
  });
  it('a restart keeps the paper book and its stop-loss order', async () => {
    const rig = await enter();
    await rig.tick(STOCK.id, PRICE, 5);
    const again = paperRig({ db: rig.db });
    await again.engine.recover();
    expect(again.engine.live()).toHaveLength(1);
    expect(await openOrders(again.broker)).toMatchObject([{ type: 'SL', qty: 32 }]);
  });
});

describe('index options (made-up chain)', () => {
  const ce: Instrument = { id: 'NFO:NIFTY26DEC24000CE', token: 9, symbol: 'NIFTY26DEC24000CE', exchange: 'NFO', kind: 'OPTION', underlying: 'NIFTY', lotSize: 65, tickPaise: 5, expiry: '2026-12-29', strikePaise: 2400000, optionType: 'CE' };
  const pe: Instrument = { ...ce, id: 'NFO:NIFTY26DEC24000PE', symbol: 'NIFTY26DEC24000PE', optionType: 'PE' };
  const setup = async () => {
    const rig = paperRig();
    rig.market.chain = [ce, pe];
    await rig.tick(NIFTY.id, 2401000);
    await rig.tick(ce.id, 15000, 5);
    await rig.tick(pe.id, 15000, 5);
    return rig;
  };
  it('a LONG buys the CE and a SHORT buys the PE; both are sold to close, never sold to open', async () => {
    const long = await setup();
    await long.engine.onCandles(NIFTY_WATCH, candlesToSignal(0));
    expect(long.db.positions('PAPER')[0]).toMatchObject({ side: 'BUY', plannedQty: 65, instrument: { optionType: 'CE' } });
    const short = await setup();
    await short.engine.onCandles(NIFTY_WATCH, candlesToSignal(2).slice());
    expect(short.db.positions('PAPER')[0]).toMatchObject({ side: 'BUY', direction: 'SHORT', instrument: { optionType: 'PE' } });
  });
  it('no contract means a skip with the reason', async () => {
    const rig = await setup();
    rig.market.chain = [];
    await rig.engine.onCandles(NIFTY_WATCH, candlesToSignal(0));
    expect(rig.db.journal({ mode: 'PAPER' })[0]).toMatchObject({ kind: 'SKIPPED', code: 'CONTRACT' });
  });
});

describe('O6 Executor on an awkward broker', () => {
  it('partial fill: the stop covers what is filled, grows with it, and the remainder is cancelled', async () => {
    const b = new HandBroker();
    const rig = await enter(b);
    b.fill(b.live('LIMIT'), 10, PRICE);
    await rig.wait(1_000);
    expect(b.live('SL').qty).toBe(10);
    b.fill(b.live('LIMIT'), 5, PRICE);
    await rig.wait(1_000);
    expect(b.live('SL').qty).toBe(15);
    await rig.wait(30_000);
    expect(only(rig)).toMatchObject({ state: 'OPEN', filledQty: 15 });
    expect(b.calls).toEqual(['place LIMIT BUY 32', 'place SL SELL 10', 'modify 15', 'cancel LIMIT']);
  });
  it('timeout after the order arrived: found by tag, never sent twice', async () => {
    const b = new HandBroker();
    b.onPlace = (r) => (r.type === 'LIMIT' ? { error: new Error('timeout'), when: 'after' } : null);
    const rig = await enter(b);
    expect(b.calls.filter((c) => c.startsWith('place LIMIT'))).toHaveLength(1);
    b.fill(b.live('LIMIT'), 32, PRICE);
    await rig.wait(1_000);
    expect(only(rig)).toMatchObject({ state: 'OPEN', filledQty: 32 });
    expect(b.calls).toEqual(['place LIMIT BUY 32', 'place SL SELL 32']);
  });
  it('timeout before the order arrived: no trade, and no resend', async () => {
    const b = new HandBroker();
    b.onPlace = () => ({ error: new Error('timeout'), when: 'before' });
    const rig = await enter(b);
    expect(only(rig).state).toBe('ENTRY_PENDING');
    await rig.wait(10_000);
    expect(only(rig).state).toBe('NOT_FILLED');
    expect(b.calls).toEqual(['place LIMIT BUY 32']);
  });
  it('the exit waits until the cancel of the stop-loss order is confirmed', async () => {
    const b = new HandBroker();
    const rig = await enter(b);
    b.fill(b.live('LIMIT'), 32, PRICE);
    await rig.wait(1_000);
    b.ignoreCancel = true;
    await rig.tick(STOCK.id, only(rig).targetPaise!, 5);
    await rig.wait(1_000);
    expect(b.calls.at(-1)).toBe('cancel SL');
    b.live('SL').status = 'CANCELLED';
    await rig.wait(1_000);
    expect(b.calls.at(-1)).toBe('place LIMIT SELL 32');
  });
  it('if the stop fills while we cancel it, no second exit is sent', async () => {
    const b = new HandBroker();
    const rig = await enter(b);
    b.fill(b.live('LIMIT'), 32, PRICE);
    await rig.wait(1_000);
    const sl = b.live('SL');
    b.ignoreCancel = true;
    await rig.tick(STOCK.id, only(rig).targetPaise!, 5);
    b.fill(sl, 32, 151000);
    await rig.wait(1_000);
    expect(only(rig)).toMatchObject({ state: 'CLOSED', exitReason: 'STOP', exitPaise: 151000 });
    expect(b.calls.filter((c) => c.startsWith('place'))).toHaveLength(2);
  });
  it('if no stop-loss order can be placed, the kill switch trips and the position is closed', async () => {
    const b = new HandBroker();
    b.onPlace = (r) => (r.type === 'SL' ? { error: new OrderRejected('no'), when: 'before' } : null);
    const rig = await enter(b);
    b.fill(b.live('LIMIT'), 32, PRICE);
    await rig.wait(1_000);
    await rig.wait(1_000);
    expect(rig.engine.kill().on).toBe(true);
    expect(b.live('MARKET')).toMatchObject({ side: 'SELL', qty: 32 });
  });
  it('a kill replaces a waiting LIMIT exit with a MARKET one, after cancelling it', async () => {
    const b = new HandBroker();
    const rig = await enter(b);
    b.fill(b.live('LIMIT'), 32, PRICE);
    await rig.wait(1_000);
    await rig.tick(STOCK.id, only(rig).targetPaise!, 5);
    await rig.engine.setKill(true, 'test');
    expect(b.calls.slice(-3)).toEqual(['place LIMIT SELL 32', 'cancel LIMIT', 'place MARKET SELL 32']);
  });
  it('a position from an earlier day is closed at the first chance', async () => {
    const b = new HandBroker();
    const rig = await enter(b);
    b.fill(b.live('LIMIT'), 32, PRICE);
    await rig.wait(1_000);
    await rig.wait(24 * 60 * MINUTE - 4 * 60 * MINUTE);
    expect(only(rig).exitReason).toBe('TIME');
  });
});

describe('O6 self-limits', () => {
  it('requests are at least 1 second apart', async () => {
    const b = new HandBroker();
    const times: number[] = [];
    const rig = paperRig({ broker: b });
    b.onPlace = () => (times.push(rig.now()), null);
    await rig.tick(STOCK.id, PRICE, 5);
    await rig.engine.onCandles(STOCK_WATCH, candlesToSignal(0));
    b.fill(b.live('LIMIT'), 32, PRICE);
    await rig.engine.onTimer();
    expect(times[1]! - times[0]!).toBeGreaterThanOrEqual(1000);
    expect(rig.engine.kill().on).toBe(false);
  });
  it('the 101st request of the day trips the kill switch and refuses the entry', async () => {
    const b = new HandBroker();
    const rig = paperRig({ broker: b });
    rig.db.setKv('order-requests:PAPER:2026-12-22', 100);
    await rig.tick(STOCK.id, PRICE, 5);
    await rig.engine.onCandles(STOCK_WATCH, candlesToSignal(0));
    await rig.engine.idle();
    expect(b.calls).toEqual([]);
    expect(rig.engine.kill()).toMatchObject({ on: true, why: expect.stringContaining('100') });
  });
  it('past the cap, exits still go through', async () => {
    const b = new HandBroker();
    const rig = await enter(b);
    b.fill(b.live('LIMIT'), 32, PRICE);
    await rig.wait(1_000);
    rig.db.setKv('order-requests:PAPER:2026-12-22', 100);
    await rig.engine.setKill(true, 'test');
    expect(b.live('MARKET').qty).toBe(32);
  });
});

it('the state machine refuses an illegal move', async () => {
  const rig = await enter();
  expect(() => moveTo(only(rig), 'EXITING')).toThrow(/cannot go/);
});
