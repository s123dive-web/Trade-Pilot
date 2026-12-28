// Rules of the pipeline that need the whole engine, and the faults of D14 and D51 to D53. All prices are made-up.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { problemWith } from '../../ai/explainer.ts';
import { OrderGuard } from '../../engine/order-guard.ts';
import type { Instrument } from '../../core/types.ts';
import type { Watch } from '../../engine/types.ts';
import { candlesToSignal, NIFTY, NIFTY_WATCH, paperRig, STOCK, STOCK_WATCH } from '../fixtures/harness.ts';
import { strategy } from '../fixtures/load.ts';
import { paperServer } from '../fixtures/paper.ts';

const LONG = candlesToSignal(0);
const SHORT = candlesToSignal(2);
type Rig = ReturnType<typeof paperRig>;
const other = (n: number): [Instrument, Watch] => {
  const i: Instrument = { ...STOCK, id: `NSE:OTHER${n}`, token: 200 + n, symbol: `OTHER${n}`, underlying: `OTHER${n}` };
  return [i, { underlying: i.underlying, kind: 'STOCK', instrument: i }];
};
const buy = async (r: Rig, i: Instrument = STOCK, w: Watch = STOCK_WATCH) => {
  await r.tick(i.id, 152_000, 5);
  await r.engine.onCandles(w, LONG);
  await r.tick(i.id, 152_000, 5);
};
const settle = async (r: Rig, price: number) => {
  for (let n = 0; n < 3; n += 1) {
    await r.tick(STOCK.id, price, 5);
    await r.wait(1500);
  }
};
const code = (r: Rig) => r.db.journal({ mode: 'PAPER' })[0]!.code;

describe('rules that need the whole pipeline', () => {
  it('O3: an opposite signal closes the trade and does not open the reverse at once', async () => {
    const r = paperRig();
    await buy(r);
    expect(r.engine.live()).toMatchObject([{ state: 'OPEN', side: 'BUY' }]);
    await r.engine.onCandles(STOCK_WATCH, SHORT);
    await settle(r, 152_000);
    expect(r.db.positions('PAPER')).toMatchObject([{ state: 'CLOSED', exitReason: 'OPPOSITE_SIGNAL' }]);
  });
  it('G5: no new trade on the same name for 30 minutes after an exit', async () => {
    const r = paperRig({ at: '12:00' });
    await buy(r);
    await settle(r, 156_000);
    expect(r.db.positions('PAPER')).toMatchObject([{ exitReason: 'TARGET' }]);
    r.setTime('12:29');
    await buy(r);
    expect(code(r)).toBe('G5');
    r.setTime('12:31');
    await buy(r);
    expect(r.engine.live()).toHaveLength(1);
  });
  it('G4: a third open position is refused at a limit of 2', async () => {
    const r = paperRig();
    for (const n of [1, 2, 3]) await buy(r, ...other(n));
    expect(r.engine.live()).toHaveLength(2);
    expect(code(r)).toBe('G4');
  });
  it('G4: a fifth trade of the day is refused at a limit of 4', async () => {
    const r = paperRig({ limits: { max_open_positions: 10 } });
    for (const n of [1, 2, 3, 4, 5]) await buy(r, ...other(n));
    expect(r.db.positions('PAPER')).toHaveLength(4);
    expect(code(r)).toBe('G4');
  });
  it('O6 and D5: an option is priced from the ask, and its stop-loss limit is 5% past the trigger', async () => {
    const r = paperRig();
    const ce: Instrument = { ...STOCK, id: 'NFO:CE', kind: 'OPTION', exchange: 'NFO', underlying: 'NIFTY', lotSize: 65, strikePaise: 2_400_000, expiry: '2026-12-29', optionType: 'CE' };
    r.market.chain = [ce];
    const tick = async () => {
      await r.tick(NIFTY.id, 2_400_000);
      const q = { bid: 14_960, ask: 15_000, ltp: 14_950, ts: r.now() };
      r.market.quotes.set(ce.id, q);
      await r.engine.onTick(ce.id, q);
    };
    await tick();
    await r.engine.onCandles(NIFTY_WATCH, LONG.map((c) => ({ ...c, volume: 0 })));
    await tick();
    expect(await r.broker.orders()).toMatchObject([{ qty: 65, limitPaise: 15_015, avgPaise: 15_000 }, { triggerPaise: 11_250, limitPaise: 10_685 }]);
  });
  it('D60: a second index is not traded in the same direction while the first one is, but the other direction is allowed', async () => {
    const r = paperRig({ limits: { max_open_positions: 10 } });
    const option = (underlying: string, optionType: 'CE' | 'PE'): Instrument => ({ ...STOCK, id: `NFO:${underlying}${optionType}`, symbol: `${underlying}${optionType}`, kind: 'OPTION', exchange: 'NFO', underlying, lotSize: 15, strikePaise: 2_400_000, expiry: '2026-12-29', optionType });
    r.market.chain = ['NIFTY', 'BANKNIFTY'].flatMap((n) => [option(n, 'CE'), option(n, 'PE')]);
    const tick = async () => {
      for (const id of [NIFTY.id, 'NSE:NIFTY BANK']) await r.tick(id, 2_400_000);
      for (const o of r.market.chain) {
        const q = { bid: 14_960, ask: 15_000, ltp: 14_950, ts: r.now() };
        r.market.quotes.set(o.id, q);
        await r.engine.onTick(o.id, q);
      }
    };
    const signal = async (w: Watch, list: typeof LONG) => {
      await tick();
      await r.engine.onCandles(w, list.map((c) => ({ ...c, volume: 0 })));
      await tick();
    };
    const bank: Watch = { underlying: 'BANKNIFTY', kind: 'INDEX', instrument: { ...NIFTY, id: 'NSE:NIFTY BANK', token: 260105, symbol: 'NIFTY BANK', underlying: 'BANKNIFTY' } };
    await signal(NIFTY_WATCH, LONG);
    await signal(bank, LONG);
    expect(r.engine.live().map((p) => p.instrument.symbol)).toEqual(['NIFTYCE']);
    expect(r.db.journal({ mode: 'PAPER' })[0]).toMatchObject({ kind: 'SKIPPED', code: 'G5', reason: expect.stringContaining('the same bet twice') });
    await signal(bank, SHORT);
    expect(r.engine.live().map((p) => p.instrument.symbol)).toEqual(['NIFTYCE', 'BANKNIFTYPE']);
    // A stock is another bet.
    await buy(r);
    expect(r.engine.live()).toHaveLength(3);
  });

  // D61: what PAPER fills when little is on offer. Prices and quantities are made-up.
  const book = async (r: Rig, bids: [number, number][], asks: [number, number][]) => {
    const q = { bid: bids[0]?.[0] ?? null, ask: asks[0]?.[0] ?? null, ltp: 152_000, ts: r.now(), bids, asks };
    r.market.quotes.set(STOCK.id, q);
    await r.engine.onTick(STOCK.id, q);
  };
  it('D61: PAPER fills only what is on offer within the limit, at the prices it is offered, and the stop-loss follows', async () => {
    const r = paperRig();
    await r.tick(STOCK.id, 152_000, 5);
    await r.engine.onCandles(STOCK_WATCH, LONG);
    const qty = r.engine.live()[0]!.plannedQty;
    // The limit is 0.1% above the ask, so the third level is too dear.
    await book(r, [[151_995, 100]], [[152_000, 4], [152_010, 6], [153_000, 900]]);
    expect(r.engine.live()[0]).toMatchObject({ state: 'ENTRY_PENDING', filledQty: 10, entryPaise: 152_006 });
    expect((await r.broker.orders()).at(-1)).toMatchObject({ type: 'SL', qty: 10 });
    await book(r, [[151_995, 100]], [[152_000, 900]]);
    expect(r.engine.live()[0]).toMatchObject({ state: 'OPEN', filledQty: qty });
    expect((await r.broker.orders()).at(-1)).toMatchObject({ type: 'SL', qty });
  });
  it('D61: an exit in pieces ends as one trade with the average price', async () => {
    const r = paperRig();
    await buy(r);
    const { filledQty: qty } = r.engine.live()[0]!;
    r.setTime('15:10');
    await r.engine.onTimer();
    await book(r, [[151_000, 10]], [[151_005, 10]]);
    expect(r.engine.live()[0]).toMatchObject({ state: 'EXITING', exitedQty: 10 });
    await book(r, [], [[151_005, 10]]);
    expect(r.engine.live()[0]).toMatchObject({ exitedQty: 10 });
    await book(r, [[150_000, 900]], [[150_005, 10]]);
    expect(r.db.positions('PAPER')).toMatchObject([{ state: 'CLOSED', exitReason: 'TIME', exitedQty: qty, exitPaise: Math.round((151_000 * 10 + 150_000 * (qty - 10)) / qty) }]);
  });
});

describe('prices and the clock', () => {
  const closers: (() => Promise<void>)[] = [];
  afterEach(async () => {
    for (const c of closers.splice(0)) await c();
  });
  const paper = async (o: Partial<Parameters<typeof paperServer>[0]> = {}) => {
    const p = await paperServer({ at: '13:44', ...o });
    closers.push(p.close);
    await p.rt.switchMode('PAPER');
    await p.zerodhaLogin();
    await p.step();
    await vi.waitFor(() => expect(p.kite.subscribed.size).toBeGreaterThan(0));
    const feed = () => p.db.events('PAPER', 50).map((e) => e.text).join('\n');
    return { ...p, feed, rows: () => p.db.journal({ mode: 'PAPER' }).map((r) => r.kind) };
  };
  /** Moves the close of the newest candle by `paise`. */
  const nudge = (paise: number) => (list: ReturnType<typeof candlesToSignal>) => list.map((c, i) => (i === list.length - 2 ? { ...c, close: c.close + paise, high: c.high + 100, low: c.low - 100 } : c));

  it('D14: nothing is read before 35 seconds, and one read alone gives no signal', async () => {
    const p = await paper();
    await p.step();
    const reads = () => p.kite.requests.filter((r) => r.path.includes('historical')).length;
    const before = reads();
    p.setTime('13:45');
    p.advance(33_000);
    await p.step();
    expect(reads()).toBe(before);
    p.advance(3_000);
    await p.step();
    expect(reads()).toBe(before + 1);
    expect(p.rows()).toEqual([]);
    p.advance(6_000);
    await p.step();
    expect(p.rows()).toEqual(['TAKEN']);
  }, 20_000);
  it('D14: a candle that changes between the reads is read again; one that keeps changing gives no signal', async () => {
    const p = await paper();
    p.kite.state.editCandles = nudge(10);
    p.setTime('13:45');
    p.advance(36_000);
    await p.step();
    p.kite.state.editCandles = (l) => l;
    p.advance(6_000);
    await p.step();
    expect(p.rows()).toEqual([]);
    p.advance(6_000);
    await p.step();
    expect(p.rows()).toEqual(['TAKEN']);

    const q = await paper();
    let n = 0;
    q.kite.state.editCandles = (l) => nudge((n += 1))(l);
    q.setTime('13:45');
    q.advance(30_000);
    for (let i = 0; i < 12; i += 1) {
      q.advance(6_000);
      await q.step();
    }
    expect(q.rows()).toEqual([]);
    expect(q.feed()).toContain('13:30 candle was not certain in time (two reads in a row did not say the same)');
  }, 30_000);
  it('D14: a candle that Zerodha changes after it was used is written in the feed', async () => {
    const p = await paper({ at: '10:14' });
    await p.candleCloses('10:15');
    expect(p.feed()).not.toContain('Zerodha changed');
    p.kite.state.editCandles = (l) => l.map((c, i) => (i === l.length - 3 ? { ...c, close: c.close + 10, high: c.high + 100 } : c));
    await p.candleCloses('10:30');
    expect(p.feed()).toMatch(/MADEUP: Zerodha changed the 10:00 candle after the app had used it/);
  }, 20_000);
  it.each([['ahead of', -8_000], ['behind', 8_000]])('D51: a clock 8 seconds %s Zerodha takes no signal and says what to do', async (word, ahead) => {
    const p = await paper();
    p.kite.state.clockAhead = ahead;
    await p.candleCloses('13:45');
    expect(p.rt.state().conditions).toMatchObject([{ id: 'CLOCK_WRONG', title: expect.stringMatching(new RegExp(`clock is [789] seconds ${word} Zerodha's`)), next: expect.stringContaining('Sync now') }]);
    p.advance(60_000);
    await p.step();
    expect(p.rows()).toEqual([]);
    expect(p.kite.writes()).toEqual([]);
  }, 20_000);
  it('D51: the warning goes away as soon as the clock is put right', async () => {
    let real = 0;
    const p = await paper({ steady: () => performance.now() + real });
    p.kite.state.clockAhead = -20_000;
    p.advance(60_000);
    real += 60_000;
    await p.candleCloses('13:45');
    expect(p.rt.state().conditions.map((c) => c.id)).toContain('CLOCK_WRONG');
    p.advance(-20_000); // the owner presses "Sync now"
    expect(p.rt.state().conditions.map((c) => c.id)).not.toContain('CLOCK_WRONG');
  }, 20_000);
  it('D51: a clock that is set back does not trip the kill switch or hold up the next order', async () => {
    for (const back of [20, 60_000]) {
      let [steady, wall] = [1000, 1e12];
      const kv = new Map<string, unknown>();
      const trips: string[] = [];
      const waits: number[] = [];
      const guard = new OrderGuard({
        mode: 'PAPER', store: { getKv: <T>(k: string) => (kv.get(k) ?? null) as T | null, setKv: (k, v) => void kv.set(k, v) }, now: () => wall, steady: () => steady,
        sleep: async (ms) => { waits.push(ms); steady += ms; wall += ms - back; }, cfg: () => strategy.execution, trip: (why) => trips.push(why),
      });
      await guard.before('ENTRY');
      steady += 300;
      wall += 300;
      await guard.before('STOP');
      expect([waits, trips]).toEqual([[700], []]);
    }
  });
  it('D52: a first option message without bid and ask is waited out, and the trade is taken', async () => {
    const p = await paper({ watch: { indices: ['NIFTY'], stocks: [] } });
    p.kite.state.shortFirst = true;
    await p.candleCloses('13:45');
    await vi.waitFor(() => expect(p.rows()).toEqual(['TAKEN']), { timeout: 8000 });
  }, 20_000);
});

describe('D53: AI text about winning and losing', () => {
  const lost = { exit_price: 98.5, result_before_charges: -400, charges: 53.99, result_after_charges: -453.99 };
  const won = { result_before_charges: 600, charges: 50, result_after_charges: 550 };
  const row = (t: string, sent: unknown) => problemWith(t, sent, { chars: 300 });
  it('a loss is never called a profit, nor the reverse', () => {
    for (const bad of ['The trade closed with a profit of ₹453.99.', 'It made ₹453.99 after charges.', 'The result was ₹453.99 after charges.', 'A winning trade.']) expect(row(bad, lost)).toMatch(/real result/);
    for (const bad of ['The trade lost ₹550.', 'The result was -₹550.', 'It ended in a loss.']) expect(row(bad, won)).toMatch(/real result/);
  });
  it('true text passes', () => {
    for (const good of ['The stop-loss was hit, so the trade closed at 98.5 with a loss of ₹453.99 after charges.', 'The net result was −₹453.99.', 'It closed inside the trading window at 98.5.']) expect(row(good, lost)).toBeNull();
    for (const good of ['The target was reached, for a profit of ₹550 after charges.', 'The stop-loss order was cancelled and the result was ₹550.']) expect(row(good, won)).toBeNull();
    expect(row('The signal was skipped because the daily loss limit was reached.', { failed_check: 'Daily loss limit' })).toBeNull();
  });
  it('a day with both: each amount and the total keep their sign', () => {
    const day = { totals: '2 trades closed: 1 won, 1 lost. Net ₹96.01', entries: [lost, won] };
    const ok = (t: string) => problemWith(t, day, { words: 120 });
    expect(ok('One trade made ₹550 and one lost ₹453.99, so the net result was ₹96.01.')).toBeNull();
    expect(ok('One trade lost ₹550 and one made ₹453.99.')).toMatch(/real result/);
    expect(ok('Overall the day ended in a loss.')).toMatch(/real result/);
    expect(problemWith('0 won and 1 lost, for a net loss of ₹453.99.', { totals: '0 won, 1 lost', entries: [lost] }, { words: 120 })).toBeNull();
  });
});
