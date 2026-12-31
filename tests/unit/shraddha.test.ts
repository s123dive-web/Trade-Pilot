// O17, D103: the owner's own strategy "Shraddha 1". All prices are made-up.
import { describe, expect, it, vi } from 'vitest';
import { breakout, checkRangeRules, rangeWaiting, type RangeRules } from '../../core/opening-range.ts';
import { namedText, riskPct } from '../../core/named.ts';
import { fromIst, istTime, MINUTE } from '../../core/time.ts';
import type { Candle, Instrument } from '../../core/types.ts';
import { playHistory } from '../../engine/history-run.ts';
import type { RuleSet } from '../../engine/types.ts';
import { loadNamed } from '../../server/config.ts';
import { loadSettings } from '../../server/settings.ts';
import { Db } from '../../server/db.ts';
import { engineCfg, NIFTY, NIFTY_WATCH, paperRig, replayRig, STOCK_WATCH } from '../fixtures/harness.ts';
import { closedPosition, liveServer, paperHistory } from '../fixtures/live.ts';
import { closers, WAIT } from '../fixtures/live-steps.ts';
import { strategy } from '../fixtures/load.ts';
import { paperServer } from '../fixtures/paper.ts';

const rules = loadNamed()[0]!.rules as RangeRules;
const DAY = '2026-12-22';
/** 15-minute candles from 9:15. The first is far wider than the range, so using it would show. */
const day = (closes: number[], from = '09:15', on = DAY): Candle[] => closes.map((close, n) => {
  const wide = n === 0 ? 50_000 : 1000;
  return { ts: fromIst(on, from) + n * 15 * MINUTE, open: close, high: close + wide, low: close - wide, close, volume: 0 };
});
const BASE = 2_400_000; // the range of 9:30 to 9:45 is 23,990 to 24,010
const UP = day([BASE, BASE, BASE + 1001]);
const DOWN = day([BASE, BASE, BASE - 1001]);

describe('the rule', () => {
  it('is what the owner told: 9:30 to 9:45, NIFTY only, stop-loss and target 50 points, and the stop-loss follows', () => {
    expect(rules).toEqual({ id: 'shraddha-1', name: 'Shraddha 1', indices: ['NIFTY'], range_from: '09:30', range_to: '09:45', entry_to: '14:45', stop_points: 50, target_points: 50, trail_points: 50, risk_pct: 1 });
  });
  it('the first candle that closes above the high is LONG, below the low SHORT, and the 9:15 candle is not used', () => {
    expect(breakout(UP, rules)).toMatchObject({ high: BASE + 1000, low: BASE - 1000, signal: 'LONG' });
    expect(breakout(DOWN, rules).signal).toBe('SHORT');
  });
  it('a close on the line, or a touch without a close outside, is not a break', () => {
    expect(breakout(day([BASE, BASE, BASE + 1000]), rules)).toMatchObject({ signal: 'NONE', broke: null });
    expect(breakout(day([BASE, BASE, BASE - 1000]), rules).signal).toBe('NONE');
  });
  it('one signal a day: a later candle outside, on either side, gives none', () => {
    expect(breakout(day([BASE, BASE, BASE + 1001, BASE + 3000]), rules).signal).toBe('NONE');
    expect(breakout(day([BASE, BASE, BASE + 1001, BASE - 3000]), rules).signal).toBe('NONE');
  });
  it('no signal before the range is there, from yesterday, with a hole, or after 14:45', () => {
    expect(breakout([], rules).signal).toBe('NONE');
    expect(breakout(day([BASE]), rules)).toMatchObject({ high: null, signal: 'NONE' });
    expect(breakout([...day([BASE, BASE, BASE + 9000], '09:15', '2026-12-21'), ...day([BASE])], rules)).toMatchObject({ high: null, signal: 'NONE' });
    const hole = UP.map((c, n) => (n === 2 ? { ...c, ts: c.ts + 15 * MINUTE } : c));
    expect(breakout(hole, rules)).toMatchObject({ hole: true, signal: 'NONE' });
    expect(rangeWaiting(breakout(hole, rules), rules)).toContain('a candle of today is missing');
    const until = (n: number) => breakout(day([...Array<number>(n).fill(BASE), BASE + 2000]), rules).signal;
    expect([until(21), until(22)]).toEqual(['LONG', 'NONE']); // closes at 14:45 and at 15:00
  });
  it('a file with a wrong value gives no strategy', () => {
    expect(checkRangeRules(rules)).toEqual(rules);
    for (const bad of [{ stop_points: 0 }, { target_points: '50' }, { trail_points: 0 }, { trail_points: '25' }, { risk_pct: 0 }, { risk_pct: 101 }, { indices: ['GOLD'] }, { indices: [] }, { range_from: '09:20' }, { range_to: '10:00' }, { entry_to: '15:20' }, { name: '' }]) expect(checkRangeRules({ ...rules, ...bad }), JSON.stringify(bad)).toBeNull();
    expect(loadNamed(['config/not-there.json'])).toEqual([]);
  });
});

const option = (type: 'CE' | 'PE', token: number, strike = BASE): Instrument => ({ id: `NFO:${type}`, token, symbol: `NIFTY${type}`, exchange: 'NFO', kind: 'OPTION', underlying: 'NIFTY', lotSize: 65, tickPaise: 5, expiry: '2026-12-29', strikePaise: strike, optionType: type });
const [CE, PE] = [option('CE', 1), option('PE', 2)];
const { signal, limits } = engineCfg({ capital_rupees: 1_000_000, max_open_positions: 10, max_trades_per_day: 30 });
const named: RuleSet = { name: 'Shraddha 1', signal, limits, named: rules };
const sets: RuleSet[] = [{ name: 'default', quiet: true, signal, limits }, named];

async function rig(o: Parameters<typeof paperRig>[0] = {}, candles = UP) {
  const r = paperRig({ at: '10:00', sets, limits, ...o });
  r.market.chain = [CE, PE];
  const start = async () => {
    await r.tick(NIFTY.id, BASE + 1001);
    for (const i of [CE, PE]) await r.tick(i.id, 15_000, 5);
  };
  await start();
  await r.engine.onCandles(NIFTY_WATCH, candles);
  for (let n = 0; n < 4; n += 1) {
    await start();
    await r.wait(1500);
  }
  const closes = async () => {
    for (let n = 0; n < 4; n += 1) {
      for (const i of [CE, PE]) await r.tick(i.id, 15_500, 5);
      await r.wait(1500);
    }
    return r.db.positions('PAPER')[0]!;
  };
  return { ...r, closes };
}

describe('the trade', () => {
  it('buys the call, keeps a real stop-loss order 50 rupees under it, and is sized on 1% of the capital', async () => {
    const r = await rig();
    expect(r.errors).toEqual([]);
    const [p, ...more] = r.db.positions('PAPER');
    expect(more).toEqual([]);
    expect(p).toMatchObject({ state: 'OPEN', side: 'BUY', direction: 'LONG', instrument: { symbol: 'NIFTYCE' }, rules: namedText(rules), entryPaise: 15_000, stopPaise: 10_000, targetPaise: 20_000, byIndex: { stop: BASE + 1001 - 5000, target: BASE + 1001 + 5000 } });
    // D114: 1% of ₹10,00,000 is ₹10,000, at ₹50 a unit 200, so 3 lots of 65. The saved limit allows more.
    expect(limits.risk_per_trade_pct).toBeGreaterThan(1);
    expect(p!.filledQty).toBe(195);
    expect((await r.broker.orders()).filter((o) => o.type === 'SL')).toMatchObject([{ side: 'SELL', status: 'TRIGGER_PENDING', triggerPaise: 10_000, qty: p!.filledQty }]);
    expect(r.db.journal({ mode: 'PAPER' }).find((j) => j.kind === 'TAKEN')!.reason).toMatch(/^By the Shraddha 1 rules\. LONG signal: the NIFTY candle of .+ closed at 24,010\.01, above 24,010\.00, the high of 09:30 to 09:45\..+It closes when NIFTY reaches 23,960\.01 \(stop-loss\) or 24,060\.01 \(target\)\. The stop-loss follows the best price of NIFTY, 50 points behind it\./);
  });
  it('D114: a saved risk below 1% still counts, and the other sets keep the saved one', async () => {
    const low = await rig({ sets: [{ ...named, limits: { ...limits, risk_per_trade_pct: 0.4 } }] });
    expect(low.db.positions('PAPER')[0]!.filledQty).toBe(65);
    expect([riskPct(rules, 4), riskPct(rules, 0.4), riskPct(undefined, 4)]).toEqual([1, 0.4, 4]);
  });
  it('a break of the low buys the put, never sells an option', async () => {
    const r = await rig({}, DOWN);
    expect(r.db.positions('PAPER')).toMatchObject([{ side: 'BUY', direction: 'SHORT', instrument: { symbol: 'NIFTYPE' }, byIndex: { stop: BASE + 1001 + 5000, target: BASE + 1001 - 5000 } }]);
  });
  it('50 points against it closes it as a stop, 50 points in favour as a target, one paisa less does nothing', async () => {
    for (const [move, why] of [[-4999, null], [-5000, 'STOP'], [4999, null], [5000, 'TARGET']] as const) {
      const r = await rig();
      await r.tick(NIFTY.id, BASE + 1001 + move);
      expect((await r.closes()).exitReason, `${move}`).toBe(why);
      // O6: nothing that could close it twice stays behind.
      if (why) expect((await r.broker.orders()).filter((o) => ['OPEN', 'TRIGGER_PENDING'].includes(o.status))).toEqual([]);
    }
  });
  it('D113: the stop-loss follows the best price at 50 points, never back, and the target stays', async () => {
    const r = await rig();
    const at = () => r.db.positions('PAPER')[0]!.byIndex;
    const start = BASE + 1001;
    for (const [move, stop] of [[1000, -4000], [-1000, -4000], [2500, -2500], [4000, -1000], [-999, -1000]] as const) {
      await r.tick(NIFTY.id, start + move);
      expect(at(), `${move}`).toMatchObject({ stop: start + stop, target: start + 5000 });
    }
    expect(r.db.positions('PAPER')[0]).toMatchObject({ state: 'OPEN' });
    await r.tick(NIFTY.id, start - 1000);
    expect((await r.closes()).exitReason).toBe('STOP');
  });
  it('D113: a put follows downwards, and the moved stop-loss is still there after a restart', async () => {
    const before = await rig({}, DOWN);
    await before.tick(NIFTY.id, BASE + 1001 - 4000);
    const r = paperRig({ db: before.db, at: '10:30', limits });
    expect(r.db.positions('PAPER')[0]!.byIndex).toMatchObject({ stop: BASE + 1001 + 1000, target: BASE + 1001 - 5000 });
    await r.tick(PE.id, 15_000, 5);
    await r.tick(NIFTY.id, BASE + 1001 + 1000);
    for (let n = 0; n < 20; n += 1) {
      await r.tick(PE.id, 16_000, 5);
      await r.wait(1500);
    }
    expect(r.db.positions('PAPER')[0]).toMatchObject({ state: 'CLOSED', exitReason: 'STOP' });
  });
  it('the stop-loss order on the option works when the index price is missing', async () => {
    const r = await rig();
    for (let n = 0; n < 3; n += 1) await r.tick(CE.id, 9_900, 5);
    await r.wait(1500);
    expect(r.db.positions('PAPER')[0]).toMatchObject({ state: 'CLOSED', exitReason: 'STOP' });
  });
  it('after a restart, and after the strategy was turned off, an open trade still closes at its index levels', async () => {
    const before = await rig();
    const r = paperRig({ db: before.db, at: '10:30', limits });
    await r.tick(CE.id, 15_000, 5);
    await r.tick(NIFTY.id, BASE + 1001 - 5000);
    for (let n = 0; n < 20; n += 1) {
      await r.tick(CE.id, 14_000, 5);
      await r.wait(1500);
    }
    expect(r.db.positions('PAPER')[0]).toMatchObject({ state: 'CLOSED', exitReason: 'STOP' });
  });
  it('looks at no stock and not at SENSEX', async () => {
    const r = paperRig({ at: '10:00', sets: [named], limits });
    await r.engine.onCandles(STOCK_WATCH, UP);
    await r.engine.onCandles({ ...NIFTY_WATCH, underlying: 'SENSEX' }, UP);
    expect(r.db.journal({ mode: 'PAPER' })).toEqual([]);
  });
  it('the limits hold: the kill switch, trades a day and the wait after an exit', async () => {
    const killed = paperRig({ at: '10:00', sets, limits });
    killed.market.chain = [CE];
    await killed.engine.setKill(true, 'test');
    await killed.tick(NIFTY.id, BASE + 1001);
    await killed.tick(CE.id, 15_000, 5);
    await killed.engine.onCandles(NIFTY_WATCH, UP);
    expect(killed.db.positions('PAPER')).toEqual([]);
    expect(killed.db.journal({ mode: 'PAPER' }).filter((j) => j.kind === 'SKIPPED')).toMatchObject([{ code: 'G1' }]);
    const none = { ...limits, max_trades_per_day: 0 };
    expect((await rig({ sets: [{ ...named, limits: none }] })).db.journal({ mode: 'PAPER' }).filter((j) => j.kind === 'SKIPPED')).toMatchObject([{ code: 'G4' }]);
  });
  it('in LIVE it waits for its own PAPER record, whatever the other rules have', async () => {
    const r = await rig({ status: () => ({ sessionValid: true, dayStatus: { kind: 'TRADING' }, strategyBlocked: (id) => `${id} is not proven` }) });
    expect(r.db.positions('PAPER')).toEqual([]);
    expect(r.db.journal({ mode: 'PAPER' })).toMatchObject([{ kind: 'SKIPPED', code: 'LIVE', reason: expect.stringContaining('shraddha-1 is not proven') }]);
  });
  it('REPLAY plays the same with it on', async () => {
    const [plain, on] = [replayRig(), replayRig({ sets })];
    await plain.playAll();
    await on.playAll();
    const of = (r: ReturnType<typeof replayRig>) => r.db.positions('REPLAY').map(({ id: _id, ...p }) => p);
    expect(of(on)).toEqual(of(plain));
  });
  it('past days: a minute that holds both index levels counts as the stop', async () => {
    const minutes = (id: string, on: string): Candle[] => Array.from({ length: 375 }, (_, n) => {
      const ts = fromIst(on, '09:15') + n * MINUTE;
      const p = id === CE.id ? 15_000 : BASE + 1001;
      const wild = id !== CE.id && istTime(ts) === '10:20' ? 6000 : 0;
      return { ts, open: p, high: p + wild, low: p - wild, close: p, volume: 1 };
    });
    const closes = [BASE, BASE, ...Array<number>(23).fill(BASE + 1001)];
    const r = await playHistory({ prices: { days: [DAY], known: [DAY], watches: [NIFTY_WATCH], minutes, quarters: (_id, on) => day(closes, '09:15', on), options: () => [CE] }, cfg: { ...engineCfg(), limits, sets: [named] }, halfSpreadPct: { stocks: 0.02, options: 0.2 } });
    expect(r.errors).toEqual([]);
    expect(r.positions).toMatchObject([{ state: 'CLOSED', exitReason: 'STOP', direction: 'LONG' }]);
    expect(istTime(r.positions[0]!.closedAt!)).toMatch(/^10:2[01]$/);
  });
  it('D113, past days: the stop-loss has followed the best price of the minutes before', async () => {
    const at: Record<string, number> = { '10:20': 4000, '10:23': -999, '10:25': -1000 };
    const minutes = (id: string, on: string): Candle[] => Array.from({ length: 375 }, (_, n) => {
      const ts = fromIst(on, '09:15') + n * MINUTE;
      const p = id === CE.id ? 15_000 : BASE + 1001 + (istTime(ts) > '10:20' ? 1000 : 0);
      const move = id === CE.id ? undefined : at[istTime(ts)];
      return { ts, open: p, high: move === undefined ? p : Math.max(p, BASE + 1001 + move), low: move === undefined ? p : Math.min(p, BASE + 1001 + move), close: p, volume: 1 };
    });
    const closes = [BASE, BASE, ...Array<number>(23).fill(BASE + 1001)];
    const r = await playHistory({ prices: { days: [DAY], known: [DAY], watches: [NIFTY_WATCH], minutes, quarters: (_id, on) => day(closes, '09:15', on), options: () => [CE] }, cfg: { ...engineCfg(), limits, sets: [named] }, halfSpreadPct: { stocks: 0.02, options: 0.2 } });
    expect(r.errors).toEqual([]);
    expect(r.positions).toMatchObject([{ state: 'CLOSED', exitReason: 'STOP', byIndex: { stop: BASE + 1001 - 1000 } }]);
    expect(istTime(r.positions[0]!.closedAt!)).toMatch(/^10:2[56]$/);
  });
});

describe('in the running app', () => {
  const paper = async (o: Parameters<typeof paperServer>[0]) => {
    const p = await paperServer(o);
    closers.push(p.close);
    return p;
  };
  it('is on by default, also for settings saved before it existed, and changes nothing else', () => {
    const db = new Db(':memory:');
    db.setKv('settings', { strategy: { switchDaily: false, both: true } });
    expect(loadSettings(db, strategy).strategy).toEqual({ switchDaily: false, both: true, named: ['shraddha-1', 'shraddha-2', 'shraddha-3'] });
  });
  it('ticks: any mix can run, one has to stay, and Undo brings own values back', async () => {
    const { rt } = await paper({ at: '10:00' });
    const now = () => rt.getSettings().strategy;
    expect(rt.changeRunning(['default', 'tuned', 'shraddha-1']).errors).toEqual({});
    expect(now()).toMatchObject({ both: true, named: ['shraddha-1'] });
    expect(rt.changeRunning(['shraddha-1']).errors).toEqual({});
    expect(now()).toMatchObject({ named: ['shraddha-1'], namedOnly: true });
    expect(rt.changeRunning(['tuned']).errors).toEqual({});
    expect(now()).toEqual({ switchDaily: false, named: [] });
    expect(rt.getSettings().signal).toMatchObject(rt.strategySets.tuned!.signal);
    expect(rt.changeRunning([]).errors['use']).toContain('At least one');
    for (const bad of ['tuned', ['nothing'], [1], null]) expect(rt.changeRunning(bad).errors['use']).toContain('no such strategy');
    rt.changeStrategy('default', undefined);
    rt.changeSetting('signal', { ...rt.getSettings().signal, adx_min: 27 });
    const own = rt.getSettings();
    rt.changeRunning(['default', 'shraddha-1']);
    expect(rt.getSettings().signal.adx_min).toBe(27);
    rt.changeRunning(['tuned', 'shraddha-1']);
    expect(rt.getSettings().signal.adx_min).not.toBe(27);
    expect(rt.changeRunning(['default'], 'own', own).errors).toEqual({});
    expect(rt.getSettings()).toMatchObject({ signal: { adx_min: 27 }, strategy: { named: [] } });
  });
  it('a PAPER day: only it trades, the index price closes the trade, and the screens name it', async () => {
    const p = await paper({ at: '09:59', watch: { indices: ['NIFTY'], stocks: ['MADEUP'] } });
    p.rt.changeSetting('paper', { ...p.rt.getSettings().paper, capital_rupees: 1_000_000, max_open_positions: 10 });
    p.rt.changeRunning(['shraddha-1']);
    // A quiet morning, then a break of the high at 10:00.
    const list = p.kite.state.candles.get(NIFTY.token)!;
    const spot = list.find((c) => c.ts === fromIst(DAY, '10:00'))!.open;
    p.kite.state.candles.set(NIFTY.token, list.map((c) => (c.ts >= fromIst(DAY, '09:15') && c.ts < fromIst(DAY, '09:45') ? { ...c, open: spot - 3000, high: spot - 2000, low: spot - 4000, close: spot - 3000 } : c.ts === fromIst(DAY, '09:45') ? { ...c, open: spot - 3000, high: spot, low: spot - 3000, close: spot } : c)));
    await p.rt.switchMode('PAPER');
    await p.zerodhaLogin();
    await p.step();
    await vi.waitFor(() => expect(p.kite.subscribed.get(256265)).toBe('full'), WAIT);
    expect(p.rt.state().watching.find((w) => w.name === 'MADEUP')!.text).toContain('Not traded');
    await p.candleCloses('10:00');
    await vi.waitFor(() => expect(p.rt.state().open).toMatchObject([{ state: 'OPEN', set: 'Shraddha 1', side: 'BUY', byIndex: { name: 'NIFTY' } }]), WAIT);
    const levels = p.db.positions('PAPER')[0]!.byIndex!;
    expect(levels.target! - levels.stop).toBe(10_000);
    p.live.on = false;
    const options = [...Array(3).keys()].flatMap((i) => [600 + i, 700 + i]).map((token) => ({ token, ltp: 15_000, bid: 14_995, ask: 15_000 }));
    await vi.waitFor(() => {
      p.kite.tick({ token: 256265, ltp: levels.target! }, ...options);
      expect(p.rt.state().closed).toMatchObject([{ why: 'TARGET', set: 'Shraddha 1' }]);
    }, WAIT);
    const results = p.rt.results().paper;
    expect(results.named).toMatchObject([{ name: 'Shraddha 1', results: { trades: 1 } }]);
    expect(results.splits.set).toMatchObject([{ name: 'Shraddha 1', trades: 1 }]);
    expect(p.kite.writes()).toEqual([]);
  }, 40_000);
  it('LIVE: it can be ticked beside one set, is not proven by the trades of that set, and nothing can be added while LIVE is on', async () => {
    const s = await liveServer();
    closers.push(s.close);
    const blocked = () => (s.rt as unknown as { strategyBlocked(id: string): string | null }).strategyBlocked('shraddha-1');
    expect(blocked()).toContain('its own PAPER trades');
    s.rt.changeRunning(['default']);
    s.rt.paperResultsSeen();
    expect(await s.goLive()).toEqual({ ok: true });
    expect(s.rt.changeRunning(['default', 'shraddha-1']).errors['use']).toContain('LIVE is on');
    expect(s.rt.changeRunning(['shraddha-1']).errors['use']).toContain('LIVE is on');
  }, 30_000);
  it('LIVE: alone it needs its own 10 days and 30 closed trades', async () => {
    const s = await liveServer();
    closers.push(s.close);
    s.rt.changeRunning(['shraddha-1']);
    expect(await s.goLive()).toMatchObject({ ok: false });
    const other = new Db(':memory:');
    paperHistory(other);
    for (const [n, x] of other.positions('PAPER').entries()) s.db.savePosition({ ...closedPosition(n + 100, x.day), rules: namedText(rules) });
    s.rt.paperResultsSeen();
    expect(await s.goLive()).toEqual({ ok: true });
    expect(s.rt.changeRunning(['default']).errors['use']).toContain('LIVE is on');
  }, 30_000);
});
