// Faults found in the December 2026 review. All prices are made-up.
import { describe, expect, it, vi } from 'vitest';
import { waitingFor } from '../../core/signals.ts';
import { summarise } from '../../core/results.ts';
import { dayWords, shortTime, fromIst } from '../../core/time.ts';
import { candlesToSignal, HandBroker, NIFTY, NIFTY_WATCH, paperRig, STOCK, STOCK_WATCH } from '../fixtures/harness.ts';
import { closers, inTrade, nextCheck, start, WAIT } from '../fixtures/live-steps.ts';
import { strategy } from '../fixtures/load.ts';
import { paperServer } from '../fixtures/paper.ts';
import { testServer } from '../fixtures/server.ts';
import type { Instrument } from '../../core/types.ts';

const PRICE = 152400;
const enter = async (o: Parameters<typeof paperRig>[0] = {}) => {
  const rig = paperRig(o);
  await rig.tick(STOCK.id, PRICE, 5);
  await rig.engine.onCandles(STOCK_WATCH, candlesToSignal(0));
  return rig;
};
const held = async () => {
  const b = new HandBroker();
  const rig = await enter({ broker: b });
  b.fill(b.live('LIMIT'), 32, PRICE);
  await rig.tick(STOCK.id, PRICE, 5);
  return { b, rig, p: () => rig.db.positions('PAPER')[0]! };
};

describe('exits', () => {
  it('D44: an old price never takes the stop-loss order away; the exit starts when prices are back', async () => {
    const { b, rig, p } = await held();
    rig.db.setKv(`day-loss:PAPER:2026-12-22`, true);
    await rig.wait(6_000);
    expect(p()).toMatchObject({ state: 'OPEN', exitReason: 'DAILY_LOSS' });
    expect(b.live('SL')).toBeDefined();
    await rig.tick(STOCK.id, PRICE, 5);
    expect(p().state).toBe('EXITING');
    expect(b.live('SL')).toBeUndefined();
    expect(b.live('LIMIT')).toMatchObject({ side: 'SELL', qty: 32 });
  });
  it('D44: the kill switch does not wait for a fresh price', async () => {
    const { b, rig } = await held();
    await rig.wait(6_000);
    await rig.engine.setKill(true, 'test');
    expect(b.live('SL')).toBeUndefined();
    expect(b.live('MARKET')).toMatchObject({ side: 'SELL', qty: 32 });
  });
  it('D45: an exit order the price has left behind is moved after 5 seconds, not 30', async () => {
    const { b, rig, p } = await held();
    await rig.tick(STOCK.id, p().targetPaise!, 5);
    const first = b.live('LIMIT');
    await rig.wait(1_000);
    await rig.tick(STOCK.id, PRICE - 2000, 5);
    expect(first.status).toBe('OPEN');
    await rig.wait(3_000);
    await rig.wait(1_000);
    await rig.tick(STOCK.id, PRICE - 2000, 5);
    expect(first.status).toBe('CANCELLED');
    expect(b.live('LIMIT').limitPaise).toBeLessThan(PRICE - 2000);
  });
  it('one position with a fault does not stop the kill switch from closing the other', async () => {
    const { b, rig, p } = await held();
    const other = { ...p(), id: 'second', underlying: 'OTHER', instrument: { ...STOCK, id: 'NSE:OTHER', symbol: 'OTHER', underlying: 'OTHER' }, createdAt: p().createdAt + 1 };
    rig.db.savePosition(other);
    for (const o of rig.db.ordersFor(p().id)) rig.db.saveOrder({ ...o, tag: `X${o.tag.slice(1)}`, positionId: 'second', orderId: `S${o.orderId}`, status: o.purpose === 'STOP' ? 'CANCELLED' : 'COMPLETE' });
    const get = b.getOrder.bind(b);
    vi.spyOn(b, 'getOrder').mockImplementation(async (id) => {
      if (id === 'H2') throw new Error('made-up fault on the first position');
      return get(id);
    });
    await rig.engine.setKill(true, 'test');
    expect(rig.errors.join()).toContain('made-up fault');
    expect(rig.db.livePositions('PAPER').map((x) => x.exitReason)).toEqual(['KILL', 'KILL']);
    expect(b.calls).toContain('place MARKET SELL 32');
  });
});

describe('entries', () => {
  it('D46: a stop-loss that would sit at zero or at the entry price means no trade', async () => {
    for (const pct of [100, 0.0001]) {
      const rig = await enter({ limits: { stop_loss_pct_stocks: pct, risk_per_trade_pct: 100 } });
      expect(rig.db.positions('PAPER')).toEqual([]);
      expect(rig.db.journal({ mode: 'PAPER' })[0]).toMatchObject({ kind: 'SKIPPED', code: 'LEVELS', reason: expect.stringContaining('Settings') });
    }
  });
  it('D46: Settings refuses such values', async () => {
    const s = await testServer();
    closers.push(s.close);
    const { paper } = s.rt.getSettings();
    expect(s.rt.changeSetting('paper', { ...paper, stop_loss_pct_options: 100 }).errors).toHaveProperty('stop_loss_pct_options');
    expect(s.rt.changeSetting('paper', { ...paper, target_pct_stocks: 100 }).errors).toHaveProperty('target_pct_stocks');
    expect(s.rt.changeSetting('live', { ...s.rt.getSettings().live, capital_rupees: 'abc' }).errors).toHaveProperty('capital_rupees');
    expect(s.rt.changeSetting('paper', { ...paper, target_pct_options: 150 }).errors).toEqual({});
  });
  it('G9: an old index price never chooses the strike, even when the option price is fresh', async () => {
    const ce: Instrument = { id: 'NFO:CE', token: 9, symbol: 'CE', exchange: 'NFO', kind: 'OPTION', underlying: 'NIFTY', lotSize: 65, tickPaise: 5, expiry: '2026-12-29', strikePaise: 2400000, optionType: 'CE' };
    const rig = paperRig();
    rig.market.chain = [ce];
    await rig.tick(NIFTY.id, 2401000);
    await rig.wait(6_000);
    await rig.tick(ce.id, 15000, 5);
    await rig.engine.onCandles(NIFTY_WATCH, candlesToSignal(0));
    expect(rig.db.journal({ mode: 'PAPER' })[0]).toMatchObject({ kind: 'SKIPPED', code: 'CONTRACT', reason: expect.stringContaining('NIFTY') });
  });
});

describe('what the owner is told', () => {
  it('prices that could not start are a banner, not silence', async () => {
    const p = await paperServer({ at: '10:01' });
    closers.push(p.close);
    await p.rt.switchMode('PAPER');
    await p.zerodhaLogin();
    const { lists } = p.kite.state;
    p.kite.state.lists = {};
    p.advance(31_000);
    await p.step();
    expect(p.rt.state().conditions).toMatchObject([{ id: 'FEED_PROBLEM', title: 'Live prices did not start' }]);
    p.kite.state.lists = lists;
    p.advance(31_000);
    await p.step();
    expect(p.rt.state().conditions.map((c) => c.id)).not.toContain('FEED_PROBLEM');
  }, 20_000);
  it('LIVE that cannot read the order book for 3 minutes says so', async () => {
    const s = await inTrade();
    const ids = () => s.rt.state().conditions.map((c) => c.id);
    expect(ids()).not.toContain('NOT_COMPARED');
    s.kite.state.bookTrouble = { status: 502, error_type: 'NetworkException' };
    await new Promise((r) => setTimeout(r, 1200)); // the last good look at the book grows old
    for (let i = 0; i < 25; i += 1) {
      s.advance(8_000);
      await s.step();
    }
    expect(ids()).toContain('NOT_COMPARED');
    s.kite.state.bookTrouble = null;
    await vi.waitFor(async () => {
      s.advance(5_000);
      await s.step();
      expect(ids()).not.toContain('NOT_COMPARED');
    }, WAIT);
  }, 60_000);
  it('D96: back in PAPER nothing is compared with Zerodha, so no banner says the comparison is late', async () => {
    const s = await start();
    const ids = () => s.rt.state().conditions.map((c) => c.id);
    expect(await s.rt.switchMode('PAPER')).toEqual({ ok: true });
    const book = () => s.kite.writes().filter((r) => r.path === '/orders').length; // reads of the order book
    const asked = book();
    expect(asked).toBeGreaterThan(0);
    for (let i = 0; i < 25; i += 1) {
      s.advance(8_000);
      await s.step();
    }
    expect(s.rt.state().mode).toBe('PAPER');
    expect(book()).toBe(asked); // the comparison really is off
    // Nothing about LIVE is on the screen in PAPER, so the top bar does not say "needs a look" because of it.
    expect(ids().filter((id) => ['NOT_COMPARED', 'MISMATCH', 'ACCOUNT_REFUSED', 'LIVE_BLOCKED', 'LIVE_OPEN'].includes(id))).toEqual([]);
    // LIVE again: the comparison runs again, and a failing one is still reported.
    expect(await s.goLive()).toEqual({ ok: true });
    expect(ids()).not.toContain('NOT_COMPARED'); // not for a moment either
    await nextCheck(s);
    await s.step();
    await vi.waitFor(() => expect(book()).toBeGreaterThan(asked), WAIT);
    expect(ids()).not.toContain('NOT_COMPARED');
    s.kite.state.bookTrouble = { status: 502, error_type: 'NetworkException' };
    await new Promise((r) => setTimeout(r, 1200));
    for (let i = 0; i < 25; i += 1) {
      s.advance(8_000);
      await s.step();
    }
    expect(ids()).toContain('NOT_COMPARED');
  }, 60_000);
  it('Watching says what each instrument still waits for, and Today shows how much of the day is used', async () => {
    const p = await paperServer({ at: '13:44' });
    closers.push(p.close);
    await p.rt.switchMode('PAPER');
    await p.zerodhaLogin();
    await p.step();
    await p.step();
    expect(p.rt.state().watching).toMatchObject([{ name: 'MADEUP', text: expect.stringMatching(/\w/) }]);
    expect(p.rt.state().limits).toEqual({ net: 0, floor: -800_000, trades: 0, maxTrades: 4 });
  }, 20_000);
  it('waitingFor names every rule that is not met', () => {
    const row = { emaFast: 11, emaSlow: 10, rsi: 72.04, adx: 15.2, vwap: 12 };
    expect(waitingFor(row, 11, true, strategy.signal)).toEqual({ lean: 'LONG', missing: ['RSI is 72.0, needs 55 to 70', 'ADX is 15.2, needs 20 or more', 'price is not above VWAP'] });
    expect(waitingFor({ ...row, rsi: 60, adx: 20 }, 13, true, strategy.signal)).toEqual({ lean: 'LONG', missing: [] });
    expect(waitingFor({ ...row, emaFast: 9, rsi: 50, adx: 30 }, 11, false, strategy.signal)).toEqual({ lean: 'SHORT', missing: ['RSI is 50.0, needs 30 to 45'] });
    expect(waitingFor({ ...row, adx: null }, 11, true, strategy.signal)).toBeNull();
  });
  it('results: average win and loss, and the deepest fall from a high point', () => {
    const t = (closedAt: number, net: number) => ({ closedAt, day: 'd', net, gross: net, charges: 0 });
    expect(summarise([t(1, 100), t(2, -300), t(3, -100), t(4, 500)])).toMatchObject({ averageWin: 300, averageLoss: -200, deepestFall: -400 });
    expect(summarise([])).toMatchObject({ averageWin: null, averageLoss: null, deepestFall: null });
    expect(summarise([t(1, -50)]).deepestFall).toBe(-50);
  });
  it('dates in words', () => {
    expect(dayWords('2026-12-05')).toBe('5 Dec 2026');
    expect(shortTime(fromIst('2026-12-05', '09:15'))).toBe('5 Dec, 09:15');
  });
});

it('two requests to play the sample days at once give one clean run', async () => {
  const s = await testServer();
  closers.push(s.close);
  await Promise.all([s.rt.switchMode('REPLAY'), s.rt.switchMode('REPLAY')]);
  await vi.waitFor(() => expect(s.rt.state().replay).toMatchObject({ running: false, index: 75 }), { timeout: 10_000 });
  expect(s.db.positions('REPLAY')).toHaveLength(3);
  expect(s.db.journal({ mode: 'REPLAY' })).toHaveLength(6);
}, 20_000);
