// D97 to D102: what Zerodha's developer forum showed can go wrong. All prices are made-up.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { priceJump } from '../../core/price-jump.ts';
import { sizePosition } from '../../core/sizing.ts';
import { fromIst } from '../../core/time.ts';
import type { Candle, Instrument } from '../../core/types.ts';
import { checkOrderLimits, loadOrderLimits } from '../../server/config.ts';
import { candlesToSignal, HandBroker, NIFTY, NIFTY_WATCH, paperRig, STOCK, STOCK_WATCH } from '../fixtures/harness.ts';
import { STATIC_IP } from '../fixtures/live.ts';
import { conditions, FLAT, inTrade, isStop, orders, PROTECTED, signal, start, trouble, WAIT, type Live } from '../fixtures/live-steps.ts';
import { paperServer } from '../fixtures/paper.ts';

const closers: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const c of closers.splice(0)) await c();
});
const said = (s: { db: Live['db'] }, mode: 'PAPER' | 'LIVE', text: string) => s.db.events(mode, 500).filter((e) => e.text.includes(text)).length;
const PAGE = { status: 403, body: '<html>Attention Required!</html>' };

describe('D97: a 403 on the price line', () => {
  const paper = async () => {
    const p = await paperServer({ at: '10:01' });
    closers.push(p.close);
    await p.rt.switchMode('PAPER');
    await p.zerodhaLogin();
    await p.step();
    await vi.waitFor(() => expect(p.kite.subscribed.get(111)).toBe('full'), WAIT);
    return p;
  };
  const loginChecks = (p: Awaited<ReturnType<typeof paper>>) => p.kite.requests.filter((r) => r.path === '/user/profile').length;

  it('a short block keeps the login, is told once, and the prices come back by themselves', async () => {
    const p = await paper();
    p.kite.state.blockSockets = true;
    p.kite.drop();
    await vi.waitFor(() => expect(loginChecks(p)).toBeGreaterThanOrEqual(2), WAIT);
    expect(p.rt.connect().kite.loggedIn).toBe(true);
    expect(said(p, 'PAPER', 'the login still works')).toBe(1);
    p.kite.subscribed.clear();
    p.kite.state.blockSockets = false;
    await vi.waitFor(() => expect(p.kite.subscribed.get(111)).toBe('full'), { timeout: 15_000, interval: 20 });
  }, 30_000);
  it('when the login cannot be checked either, it is kept', async () => {
    const p = await paper();
    p.kite.state.profile = PAGE;
    p.kite.state.blockSockets = true;
    p.kite.drop();
    await vi.waitFor(() => expect(said(p, 'PAPER', 'did not say that the login has ended')).toBe(1), WAIT);
    expect(p.rt.connect().kite.loggedIn).toBe(true);
  }, 30_000);
  it('when Zerodha says that the login is over, it is forgotten as before', async () => {
    const p = await paper();
    p.kite.accessTokens.clear();
    p.kite.drop();
    await vi.waitFor(() => expect(p.rt.connect().kite.loggedIn).toBe(false), WAIT);
  }, 30_000);
  it('a blocked stop-loss order is sent again and does not switch the kill switch on', async () => {
    const s = await start();
    trouble(s, 3, { status: 403 }, isStop);
    await signal(s);
    await vi.waitFor(() => expect(orders(s)).toEqual(PROTECTED), WAIT);
    expect(conditions(s)).not.toContain('KILL_ON');
    expect(s.rt.connect().kite.loggedIn).toBe(true);
  }, 30_000);
});

describe('D98: the exchange time of a price', () => {
  const at = (s: Live, price: number, ageMs: number) => s.kite.tick({ token: 111, ltp: price, bid: price - 5, ask: price, madeAt: s.now() - ageMs });
  it('an old price that arrives now closes nothing, and only old prices count as no prices', async () => {
    const s = await inTrade();
    s.live.on = false;
    at(s, 155000, 60_000); // above the target
    await new Promise((r) => setTimeout(r, 200));
    await s.step();
    expect(s.rt.state().closed).toEqual([]);
    s.advance(11_000);
    at(s, 155000, 60_000);
    await new Promise((r) => setTimeout(r, 200));
    expect(conditions(s)).toContain('DATA_STALE');
    await vi.waitFor(() => {
      at(s, 155000, 2_000);
      expect(s.rt.state().closed).toMatchObject([{ why: 'TARGET' }]);
    }, WAIT);
  }, 30_000);
  it('a signal with only old prices opens no trade', async () => {
    const s = await start();
    s.live.on = false;
    s.advance(6_000);
    const old = setInterval(() => at(s, 149000, 60_000), 50);
    closers.push(async () => clearInterval(old));
    await signal(s);
    await vi.waitFor(() => expect(s.db.journal({ mode: 'LIVE' })[0]?.code).toBe('G9'), { timeout: 12_000 });
    expect(s.kite.orderCalls()).toEqual([]);
  }, 30_000);
});

describe('D99: the most the exchange takes in one order', () => {
  const ce: Instrument = { id: 'NFO:CE', token: 9, symbol: 'CE', exchange: 'NFO', kind: 'OPTION', underlying: 'NIFTY', lotSize: 65, tickPaise: 5, expiry: '2026-12-29', strikePaise: 2400000, optionType: 'CE' };
  const run = async (orderMax?: Record<string, number>) => {
    const rig = paperRig({ limits: { capital_rupees: 10_000_000 }, ...(orderMax ? { orderMax } : {}) });
    rig.market.chain = [ce];
    await rig.tick(NIFTY.id, 2401000);
    await rig.tick(ce.id, 15000, 5);
    await rig.engine.onCandles(NIFTY_WATCH, candlesToSignal(0));
    return rig;
  };
  it('a larger size is cut to whole lots under it, and the Sizer says why', async () => {
    expect((await run()).db.positions('PAPER')[0]!.plannedQty).toBeGreaterThan(1755);
    const rig = await run({ NIFTY: 1800 });
    expect(rig.db.positions('PAPER')[0]!.plannedQty).toBe(1755); // 27 lots of 65
    expect(rig.db.events('PAPER', 100).map((e) => e.text).join('\n')).toContain("limited by the exchange's limit of 1800 in one order");
  });
  it('an index without a known limit is skipped with the reason', async () => {
    const rig = await run({ BANKNIFTY: 600 });
    expect(rig.db.positions('PAPER')).toEqual([]);
    expect(rig.db.journal({ mode: 'PAPER' })[0]).toMatchObject({ code: 'ORDER_MAX', reason: expect.stringContaining('NIFTY options') });
  });
  it('a limit under one lot leaves nothing to buy', () => {
    expect(sizePosition({ capitalPaise: 1e9, riskPerTradePct: 2, maxPositionPct: 25, stopLossPct: 25, entryPaise: 10000, lotSize: 65, maxOrderQty: 64 })).toMatchObject({ qty: 0, limitedBy: 'ORDER' });
  });
  it('the file names every index of the app, and a broken value is left out', () => {
    expect(Object.keys(loadOrderLimits()).sort()).toEqual(['BANKNIFTY', 'NIFTY', 'SENSEX']);
    expect(checkOrderLimits({ verified_on: '2026-12-31', most_in_one_order: { NIFTY: '1800', BANKNIFTY: 0, SENSEX: 1000 } })).toEqual({ SENSEX: 1000 });
    expect(checkOrderLimits({ verified_on: null, most_in_one_order: { NIFTY: 1800 } })).toEqual({});
    expect(checkOrderLimits(null)).toEqual({});
  });
});

describe('D100: a stock whose price jumped overnight', () => {
  const candle = (day: string, hhmm: string, open: number, close = open): Candle => ({ ts: fromIst(day, hhmm), open, high: Math.max(open, close), low: Math.min(open, close), close, volume: 1 });
  it('finds a change of 10% or more between two days, up or down, and nothing inside a day', () => {
    expect(priceJump([candle('2026-12-21', '15:15', 1000), candle('2026-12-22', '09:15', 901)])).toBeNull();
    expect(priceJump([candle('2026-12-21', '15:15', 1000), candle('2026-12-22', '09:15', 900)])).toEqual({ day: '2026-12-22', from: 1000, to: 900 });
    expect(priceJump([candle('2026-12-21', '15:15', 1000), candle('2026-12-22', '09:15', 1100)])).not.toBeNull();
    expect(priceJump([candle('2026-12-22', '09:15', 1000), candle('2026-12-22', '09:30', 500)])).toBeNull();
    expect(priceJump([])).toBeNull();
  });
  it('opens no trade in it and says why. Without the jump the same signal trades', async () => {
    const run = async (split: boolean) => {
      // The first sample day twice more in front, so the averages have settled, and one candle before it all. With split that one stands 25% higher.
      const candles = candlesToSignal(0);
      const back = (c: Candle, days: number, x = 1): Candle => ({ ...c, ts: c.ts - days * 86_400_000, open: Math.round(c.open * x), high: Math.round(c.high * x), low: Math.round(c.low * x), close: Math.round(c.close * x) });
      const first = candles.filter((c) => c.ts < fromIst('2026-12-22', '00:00'));
      const before = [back(first[0]!, 3, split ? 1.25 : 1), ...first.map((c) => back(c, 2)), ...first.map((c) => back(c, 1))];
      const rig = paperRig();
      await rig.tick(STOCK.id, 149000, 5);
      await rig.engine.onCandles(STOCK_WATCH, [...before, ...candles]);
      return rig;
    };
    expect((await run(false)).db.positions('PAPER')).toHaveLength(1);
    const rig = await run(true);
    expect(rig.db.positions('PAPER')).toEqual([]);
    expect(rig.db.journal({ mode: 'PAPER' })[0]).toMatchObject({ kind: 'SKIPPED', code: 'JUMP', reason: expect.stringContaining('overnight') });
  });
});

describe('D101: closing faster', () => {
  const held = async () => {
    const b = new HandBroker();
    const rig = paperRig({ broker: b });
    await rig.tick(STOCK.id, 149000, 5);
    await rig.engine.onCandles(STOCK_WATCH, candlesToSignal(0));
    b.fill(b.live('LIMIT'), 33, 149000);
    await rig.tick(STOCK.id, 149000, 5);
    expect(b.live('SL')).toMatchObject({ qty: 33 });
    return { b, rig };
  };
  const markets = (b: HandBroker) => b.book.filter((o) => o.type === 'MARKET');
  it('an open MARKET exit is sent again after 5 seconds, three times, then every 30 seconds, never two at once', async () => {
    const { b, rig } = await held();
    await rig.engine.setKill(true, 'a test');
    expect(markets(b)).toHaveLength(1);
    await rig.wait(4_000);
    expect(markets(b)).toHaveLength(1);
    await rig.wait(1_500);
    expect(markets(b).map((o) => o.status)).toEqual(['CANCELLED', 'OPEN']);
    b.fill(b.live('MARKET'), 10, 148900); // the next one is only for the rest
    await rig.wait(5_500);
    expect(markets(b).at(-1)).toMatchObject({ qty: 23, status: 'OPEN' });
    await rig.wait(5_500);
    expect(markets(b)).toHaveLength(4);
    await rig.wait(20_000);
    expect(markets(b)).toHaveLength(4);
    await rig.wait(10_500);
    expect(markets(b)).toHaveLength(5);
    b.fill(b.live('MARKET'), 23, 148900);
    await rig.wait(1_000);
    expect(rig.db.positions('PAPER')[0]).toMatchObject({ state: 'CLOSED', exitedQty: 33, exitReason: 'KILL' });
  });
  it('a stop-loss order that the price jumped over is replaced after 5 seconds. One that can still fill gets its 30', async () => {
    for (const jumped of [true, false]) {
      const { b, rig } = await held();
      const sl = b.live('SL');
      sl.status = 'OPEN'; // triggered
      const price = sl.limitPaise! + (jumped ? -500 : 5);
      const second = async (n: number) => {
        for (let i = 0; i < n; i++) {
          await rig.tick(STOCK.id, price, 0);
          await rig.wait(1_000);
        }
      };
      await second(4);
      expect(b.live('SL')).toBeDefined();
      await second(4);
      expect(sl.status).toBe(jumped ? 'CANCELLED' : 'OPEN');
      expect(b.live('LIMIT') !== undefined).toBe(jumped);
      await second(24);
      expect(sl.status).toBe('CANCELLED');
    }
  });
});

describe('D102: the address during a LIVE day', () => {
  it('is checked again by itself. A new one stops new trades, warns while a trade is open, and does not stop the close', async () => {
    const s = await inTrade();
    const wait = async (ms: number) => {
      s.advance(ms);
      await s.step();
    };
    s.kite.state.ip = '198.51.100.9';
    await wait(5 * 60_000);
    await new Promise((r) => setTimeout(r, 200));
    expect(conditions(s)).not.toContain('ADDRESS_WRONG');
    await wait(6 * 60_000);
    await vi.waitFor(() => expect(conditions(s)).toEqual(expect.arrayContaining(['ADDRESS_WRONG', 'LIVE_BLOCKED'])), WAIT);
    expect(said(s, 'LIVE', 'no longer the one registered')).toBe(1);
    s.kite.state.ip = STATIC_IP;
    await wait(61_000);
    await vi.waitFor(() => expect(conditions(s)).not.toContain('ADDRESS_WRONG'), WAIT);
    expect(said(s, 'LIVE', 'the registered one again')).toBe(1);
    s.kite.state.ip = '198.51.100.9';
    await wait(11 * 60_000);
    await vi.waitFor(() => expect(conditions(s)).toContain('ADDRESS_WRONG'), WAIT);
    await s.rt.setKill(true);
    await vi.waitFor(() => expect(orders(s)).toEqual(FLAT), WAIT);
    expect(conditions(s)).not.toContain('ADDRESS_WRONG');
  }, 30_000);
  it('a check without an answer changes nothing, and in PAPER nothing is asked', async () => {
    const s = await start();
    s.kite.state.ip = 'no address';
    s.advance(11 * 60_000);
    await s.step();
    await new Promise((r) => setTimeout(r, 200));
    expect(conditions(s)).not.toContain('LIVE_BLOCKED');
    await s.rt.switchMode('PAPER');
    const asked = () => s.kite.requests.filter((r) => r.path === '/myip').length;
    const before = asked();
    s.advance(11 * 60_000);
    await s.step();
    await new Promise((r) => setTimeout(r, 200));
    expect(asked()).toBe(before);
  }, 30_000);
});
