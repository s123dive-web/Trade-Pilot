// O15: the hourly profit check, as a rule and on the whole engine and server. All prices are made-up.
import { describe, expect, it } from 'vitest';
import { computeCharges } from '../../core/costs.ts';
import { leftAlonePrice, signalOf } from '../../core/left-alone.ts';
import { rulesOf } from '../../core/live-gate.ts';
import { dueHour, isWeak, oldEnough, profitIsEnough, weakestFew, weakness } from '../../core/profit-check.ts';
import { fromIst } from '../../core/time.ts';
import type { Candle, Instrument } from '../../core/types.ts';
import type { Position } from '../../engine/types.ts';
import { candlesToSignal, paperRig, replayRig, STOCK, STOCK_WATCH } from '../fixtures/harness.ts';
import { closedPosition, liveServer } from '../fixtures/live.ts';
import { closers } from '../fixtures/live-steps.ts';
import { fixtureRates, sampleCandles, strategy } from '../fixtures/load.ts';
import { paperServer } from '../fixtures/paper.ts';

const DAY = '2026-12-22';
const at = (hhmm: string) => fromIst(DAY, hhmm);
/** Flat candles from 09:15, one for each close. Volume 0 leaves VWAP empty unless a test gives one. */
const line = (closes: number[], volume = 0): Candle[] => closes.map((close, i) => ({ ts: at('09:15') + i * 900_000, open: close, high: close, low: close, close, volume }));
const RISE = [1000, 1000, 1000, 1010, 1020, 1030, 1020].map((x) => x * 100); // closes at 11:00
const LONG = { direction: 'LONG' as const, entryPaise: 100_000, openedAt: at('09:46') };

describe('O15 the rule', () => {
  it('is due at 10:00 to 15:00 on the hour, for five minutes', () => {
    expect(['09:00', '09:59', '10:00', '10:04', '10:05', '12:01', '15:00', '15:05', '16:00'].map((t) => dueHour(at(t)))).toEqual([null, null, at('10:00'), at('10:00'), null, at('12:00'), at('15:00'), null, null]);
  });
  it('leaves a trade alone until it is 15 minutes old', () => {
    expect([oldEnough(at('10:45'), at('11:00')), oldEnough(at('10:45') + 1, at('11:00')), oldEnough(null, at('11:00'))]).toEqual([true, false, false]);
  });
  it('step 1: two thirds of the risk, exactly on the edge counts, and never without a net profit', () => {
    const t = { direction: 'LONG' as const, entryPaise: 100_000, stopPct: 0.75 };
    expect([profitIsEnough(t, 100_500, 1), profitIsEnough(t, 100_499, 1), profitIsEnough(t, 100_500, 0), profitIsEnough(t, 99_000, 1)]).toEqual([true, false, false, false]);
    const s = { ...t, direction: 'SHORT' as const };
    expect([profitIsEnough(s, 99_500, 1), profitIsEnough(s, 99_501, 1), profitIsEnough(s, 100_500, 1)]).toEqual([true, false, false]);
  });
  it('step 2: each sign on its own, and one sign is not enough', () => {
    const back = weakness(LONG, line(RISE)); // best 30, now 20, up on the hour and above the average
    expect(back.signs).toEqual(['it gave back 33% of its best profit']);
    expect(isWeak(back)).toBe(false);
    const slow = weakness(LONG, line([1000, 1000, 1040, 1040, 1040, 1040, 1039].map((x) => x * 100)));
    expect(slow.signs).toEqual(['the last hour went against it']);
    const heavy = line([1000, 1010, 1020, 1030, 1030, 1030, 1031].map((x) => x * 100), 1).map((c, i) => (i === 3 ? { ...c, volume: 10_000, high: 110_000, low: 103_000 } : c));
    expect(weakness({ ...LONG, openedAt: at('10:31') }, heavy).signs).toEqual(['the price was below VWAP']);
  });
  it('step 2: two signs are enough, the same for a SHORT turned round', () => {
    const up = line([1000, 1000, 1040, 1040, 1040, 1030, 1020].map((x) => x * 100));
    expect(isWeak(weakness(LONG, up))).toBe(true);
    expect(weakness(LONG, up).signs[0]).toBe('it gave back 50% of its best profit');
    const down = line([1000, 1000, 960, 960, 960, 965, 985].map((x) => x * 100));
    const s = weakness({ ...LONG, direction: 'SHORT' }, down);
    expect(s.signs).toEqual(['it gave back 63% of its best profit', 'the last hour went against it']);
    expect(isWeak(s)).toBe(true);
  });
  it('step 2: the price before the entry is not a best profit, and nothing earlier than today counts as the last hour', () => {
    const spike = line([1000, 1000, 1000, 1010, 1010, 1010, 1010].map((x) => x * 100)).map((c, i) => (i === 2 ? { ...c, high: 120_000 } : c));
    expect(weakness(LONG, spike).gaveBack).toBe(0);
    const yesterday = line([1100, 1100, 1100, 1100].map((x) => x * 100)).map((c, i) => ({ ...c, ts: at('09:15') - (4 - i) * 900_000 - 64_800_000 }));
    expect(weakness(LONG, [...yesterday, ...line([100_000, 100_000, 101_000])]).signs).not.toContain('the last hour went against it');
  });
  it('step 3: at most a third, always at least one, the weakest first', () => {
    const w = (signs: number, gaveBack: number) => ({ signs: Array<string>(signs).fill('x'), gaveBack });
    const all = [w(2, 0.4), w(3, 0.1), w(2, 0.9), w(4, 0)];
    expect(weakestFew(all, 6)).toEqual([all[3], all[1]]);
    expect([1, 2, 3, 5, 6, 9].map((n) => weakestFew(all, n).length)).toEqual([1, 1, 1, 1, 2, 3]);
    expect(weakestFew([], 9)).toEqual([]);
  });
});

describe('O15 in the engine', () => {
  const ENTRY = 100_000;
  /** Best 1020, now 1006: gave back 70% and fell over the last hour. */
  const WEAK = line([1000, 1000, 1010, 1020, 1015, 1010, 1006].map((x) => x * 100));
  const PRICE = 100_600;
  const stock = (n: number): Instrument => ({ ...STOCK, id: `NSE:S${n}`, token: 200 + n, symbol: `S${n}`, underlying: `S${n}` });
  type Rig = ReturnType<typeof paperRig>;
  /** Trades with a filled entry order, opened at 09:46. */
  const rig = async (trades: Partial<Position>[], price = PRICE): Promise<Rig> => {
    const r = paperRig({ at: '10:59', limits: { max_daily_loss_pct: 90 } });
    for (const [i, over] of trades.entries()) {
      const instrument = stock(i);
      const side = over.side ?? 'BUY';
      const p = closedPosition(i, DAY, {
        instrument, underlying: instrument.underlying, state: 'OPEN', plannedQty: 100, filledQty: 100, exitedQty: 0, entryPaise: ENTRY, exitPaise: null, stopPaise: side === 'BUY' ? 99_250 : 100_750, targetPaise: side === 'BUY' ? 101_500 : 98_500,
        createdAt: at('09:46'), openedAt: at('09:46'), closedAt: null, exitReason: null, gross: null, charges: null, net: null, profitCheck: true, ...over,
      });
      r.db.savePosition(p);
      r.db.saveOrder({ tag: `E${i}`, positionId: p.id, mode: 'PAPER', purpose: 'ENTRY', sendState: 'SENT', orderId: `E${i}`, side, qty: 100, type: 'LIMIT', limitPaise: ENTRY, triggerPaise: null, status: 'COMPLETE', filled: 100, avgPaise: ENTRY, createdAt: at('09:46'), triggeredAt: null, cancelAskedAt: null });
    }
    r.setTime('11:00');
    for (const i of trades.keys()) await r.tick(stock(i).id, price, 5);
    return r;
  };
  const candles = async (r: Rig, which: number[], list = WEAK) => {
    for (const i of which) await r.engine.onCandles({ underlying: `S${i}`, kind: 'STOCK', instrument: stock(i) }, list);
  };
  const go = async (r: Rig, n: number, price = PRICE) => {
    for (let k = 0; k < 5; k += 1) {
      for (let i = 0; i < n; i += 1) await r.tick(stock(i).id, price, 5);
      await r.wait(500);
    }
    expect(r.errors).toEqual([]);
  };
  const why = (r: Rig) => r.db.positions('PAPER').map((p) => p.exitReason);
  const said = (r: Rig) => r.db.events('PAPER', 200).map((e) => e.text).filter((t) => t.startsWith('Hourly profit check'));

  it('closes a weak trade in profit, and says why in the journal and in Activity', async () => {
    const r = await rig([{}]);
    await candles(r, [0]);
    await go(r, 1);
    expect(r.db.positions('PAPER')).toMatchObject([{ state: 'CLOSED', exitReason: 'PROFIT_CHECK' }]);
    expect(r.db.positions('PAPER')[0]!.net).toBeGreaterThan(0);
    expect(r.db.journal({ mode: 'PAPER' })[0]!.reason).toContain('because profit was booked by the hourly check: it gave back 70% of its best profit and the last hour went against it');
    expect(said(r)).toEqual([expect.stringContaining('Hourly profit check at 11:00: 1 trade looked at, 1 closed. S0: it gave back 70%')]);
  });
  it('closes a weak SHORT in profit too', async () => {
    const r = await rig([{ side: 'SELL', direction: 'SHORT' }], 99_400);
    await candles(r, [0], line([1000, 1000, 990, 980, 985, 990, 994].map((x) => x * 100)));
    await go(r, 1, 99_400);
    expect(why(r)).toEqual(['PROFIT_CHECK']);
  });
  it('never closes a losing trade, nor one with a small profit, nor a strong one', async () => {
    for (const [price, list] of [[99_600, WEAK], [100_100, WEAK], [101_000, line([1000, 1002, 1004, 1006, 1008, 1009, 1010].map((x) => x * 100))]] as const) {
      const r = await rig([{}], price);
      await candles(r, [0], [...list]);
      await go(r, 1, price);
      expect(why(r)).toEqual([null]);
      expect(said(r)).toEqual(['Hourly profit check at 11:00: 1 trade looked at, none closed']);
    }
  });
  it('never closes more than a third at once, and names the weak ones it kept', async () => {
    const r = await rig(Array(7).fill({}));
    await candles(r, [0, 1, 2, 3, 4, 5, 6]);
    await go(r, 7);
    expect(why(r).filter((x) => x === 'PROFIT_CHECK')).toHaveLength(2);
    expect(said(r)).toHaveLength(1);
    expect(said(r)[0]).toContain('Also weak, but only a third may close at once: S2, S3, S4, S5, S6');
  });
  it('waits for a missing candle, then leaves that trade alone, says so, and still does the others', async () => {
    const r = await rig([{}, {}]);
    await candles(r, [0]);
    await candles(r, [1], WEAK.slice(0, -1));
    await go(r, 2);
    expect(why(r)).toEqual([null, null]);
    r.setTime('11:02');
    await go(r, 2);
    expect(why(r)).toEqual(['PROFIT_CHECK', null]);
    expect(said(r)[0]).toContain('Left alone, because a candle or a fresh price was missing: S1');
  });
  it('an old price closes nothing', async () => {
    const r = await rig([{}]);
    await candles(r, [0]);
    r.setTime('11:02');
    await r.engine.onTimer();
    expect(why(r)).toEqual([null]);
    expect(said(r)[0]).toContain('missing: S0');
  });
  it('runs once an hour, also after a restart, and leaves an hour out when the app comes late', async () => {
    const r = await rig(Array(6).fill({}));
    await candles(r, [0, 1, 2, 3, 4, 5]);
    await go(r, 6);
    const again = paperRig({ db: r.db, at: '11:01' });
    for (let i = 0; i < 6; i += 1) await again.engine.onCandles({ underlying: `S${i}`, kind: 'STOCK', instrument: stock(i) }, WEAK);
    await go(again, 6);
    expect(why(again).filter((x) => x === 'PROFIT_CHECK')).toHaveLength(2);
    again.setTime('12:05');
    await go(again, 6);
    expect(said(again)).toHaveLength(1);
  });
  it('does not touch a trade opened without it, one too new, or anything while the kill switch is on', async () => {
    const r = await rig([{}, { openedAt: at('10:46') }]);
    r.db.savePosition((({ profitCheck: _x, ...p }) => p)(r.db.positions('PAPER')[0]!));
    await candles(r, [0, 1]);
    await go(r, 2);
    expect(why(r)).toEqual([null, null]);
    expect(said(r)).toEqual([]);
    const killed = await rig([{}]);
    await candles(killed, [0]);
    await killed.engine.setKill(true, 'a test');
    await go(killed, 1);
    expect(why(killed)).toEqual(['KILL']);
  });
  it('a stock trade opened with the switch on is marked for good; with it off, and in REPLAY, it is not', async () => {
    const buy = async (profitCheck: boolean) => {
      const r = paperRig({ profitCheck });
      await r.tick(STOCK.id, 152_000, 5);
      await r.engine.onCandles(STOCK_WATCH, candlesToSignal(0));
      return r.db.positions('PAPER')[0]!;
    };
    expect(await buy(true)).toHaveProperty('profitCheck', true);
    expect(await buy(false)).not.toHaveProperty('profitCheck');
    const replay = replayRig();
    await replay.playAll();
    expect(replay.db.positions('REPLAY').some((p) => p.profitCheck || p.exitReason === 'PROFIT_CHECK')).toBe(false);
  });
});

describe('O15 left alone', () => {
  const rules = rulesOf(strategy.signal);
  const full = (over: Record<number, Partial<Candle>> = {}) => line(Array<number>(25).fill(100_500)).map((c, i) => ({ ...c, ...over[i] }));
  const p = { day: DAY, direction: 'LONG' as const, stopPaise: 99_250, targetPaise: 101_500, closedAt: at('11:01'), rules };
  it('reads the rules back from a trade', () => {
    expect(signalOf(rules)).toEqual(strategy.signal);
    expect([signalOf('own values'), signalOf(undefined)]).toEqual([null, null]);
  });
  it('ends at the stop-loss, the target or 15:10, whichever comes first, and the stop-loss wins a tie', () => {
    expect(leftAlonePrice(p, full({ 10: { high: 101_600 }, 12: { low: 99_000 } }))).toBe(101_500);
    expect(leftAlonePrice(p, full({ 10: { low: 99_000 }, 12: { high: 101_600 } }))).toBe(99_250);
    expect(leftAlonePrice(p, full({ 10: { high: 101_600, low: 99_000 } }))).toBe(99_250);
    expect(leftAlonePrice(p, full({ 10: { open: 99_000, low: 98_900 } }))).toBe(99_000);
    expect(leftAlonePrice(p, full({ 23: { close: 100_700 } }))).toBe(100_700);
    // Before it was closed nothing counts.
    expect(leftAlonePrice(p, full({ 5: { low: 90_000 } }))).toBe(100_500);
  });
  it('ends at an opposite signal', () => {
    const list = sampleCandles();
    const short = { ...p, day: '2026-12-22', direction: 'SHORT' as const, stopPaise: 1e9, targetPaise: 1, closedAt: at('13:01') };
    expect(leftAlonePrice(short, list)).toBe(list.find((c) => c.ts === at('13:30'))!.close);
  });
  it('is not known while the day goes on, or with a candle missing', () => {
    expect(leftAlonePrice(p, full().slice(0, 20))).toBeNull();
    expect(leftAlonePrice(p, full().filter((_, i) => i !== 12))).toBeNull();
    expect(leftAlonePrice({ ...p, rules: undefined }, full())).toBeNull();
  });
});

describe('O15 on the server', () => {
  it('is on by default, also for settings saved before it existed, is checked, and can be switched off', async () => {
    const s = await paperServer({ at: '10:00' });
    closers.push(s.close);
    expect(s.rt.getSettings().profitCheck).toEqual({ enabled: true });
    const { profitCheck: _new, ...older } = s.db.getKv<Record<string, unknown>>('settings')!;
    s.db.setKv('settings', older);
    expect(s.rt.changeSetting('profitCheck', { enabled: 'no' }).errors).toEqual({ enabled: 'Choose on or off' });
    expect(s.rt.changeSetting('profitCheck', { enabled: false }).settings.profitCheck).toEqual({ enabled: false });
    expect(s.db.events('REPLAY', 5).map((e) => e.text)).toContain('The owner saved the profitCheck settings. Hourly profit check on to off');
  });
  it('L4 counts only PAPER stock trades made with the switch as it is now', async () => {
    const s = await liveServer({ at: '10:00' });
    closers.push(s.close);
    const l4 = () => s.rt.liveInfo().checks.find((c) => c.id === 'L4')!.detail;
    // The made-up history was made with the check on.
    expect(l4()).toContain(' 30 closed trades');
    s.rt.changeSetting('profitCheck', { enabled: false });
    expect(l4()).toContain(' 0 closed trades');
    expect(l4()).toContain('Not counted: 30 closed');
  });
  it('Results shows what a booked trade would have made if left alone', async () => {
    const s = await paperServer({ at: '16:00' });
    closers.push(s.close);
    const candles = line(Array<number>(25).fill(100_500)).map((c, i) => (i === 10 ? { ...c, high: 101_600 } : c));
    s.db.saveCandles('MADEUP', candles);
    const booked = { exitReason: 'PROFIT_CHECK', exitNote: 'it gave back 70% of its best profit', filledQty: 100, entryPaise: 100_000, stopPaise: 99_250, targetPaise: 101_500, createdAt: at('09:46'), openedAt: at('09:46'), closedAt: at('11:01') } as const;
    s.db.savePosition(closedPosition(1, DAY, booked));
    s.db.savePosition(closedPosition(2, DAY));
    const list = s.rt.results().paper.list;
    const [other, trade] = [list.find((t) => t.reason === 'TIME')!, list.find((t) => t.reason === 'PROFIT_CHECK')!];
    expect(other).toMatchObject({ note: null, booked: null });
    expect(trade.note).toBe(booked.exitNote);
    // ₹15 a share on 100 shares, less the charges for both orders.
    const paid = computeCharges([{ side: 'BUY', qty: 100, pricePaise: 100_000 }, { side: 'SELL', qty: 100, pricePaise: 101_500 }], 'STOCK', 'NSE', fixtureRates).total;
    expect(trade.booked!.leftAlone).toBe(150_000 - paid);
  });
});
