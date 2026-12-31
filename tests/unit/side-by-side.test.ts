// D78: the default and the tuned rules trade side by side in PAPER. All prices are made-up.
import { describe, expect, it, vi } from 'vitest';
import { rulesOf } from '../../core/live-gate.ts';
import type { RuleSet } from '../../engine/types.ts';
import { candlesToSignal, engineCfg, paperRig, replayRig, STOCK, STOCK_WATCH } from '../fixtures/harness.ts';
import { closedPosition, LIVE_LIMITS, liveServer } from '../fixtures/live.ts';
import { closers, signal as signalNow, WAIT } from '../fixtures/live-steps.ts';
import { strategy } from '../fixtures/load.ts';
import { paperServer } from '../fixtures/paper.ts';

const PRICE = 152_000;
const { signal, limits } = engineCfg();
/** Fires on the same candles as the default set, so both can be tried at once. */
const sets = (over: Partial<RuleSet['limits']> = {}, tuned: Partial<RuleSet['signal']> = {}): RuleSet[] => [
  { name: 'tuned', signal: { ...signal, adx_min: 19, ...tuned }, limits: { ...limits, stop_loss_pct_stocks: 1, target_pct_stocks: 3, ...over } },
  { name: 'default', signal, limits: { ...limits, ...over } },
];
type Rig = ReturnType<typeof paperRig>;
const fill = async (r: Rig) => {
  for (let n = 0; n < 4; n += 1) {
    await r.tick(STOCK.id, PRICE, 5);
    await r.wait(1500);
  }
};
const signalled = async (s: RuleSet[], o: Parameters<typeof paperRig>[0] = {}): Promise<Rig> => {
  const r = paperRig({ sets: s, ...o });
  await r.tick(STOCK.id, PRICE, 5);
  await r.engine.onCandles(STOCK_WATCH, candlesToSignal(0));
  await fill(r);
  return r;
};

describe('D78 in the engine', () => {
  it('each set opens its own trade on the same stock, with its own rules, stop-loss and target', async () => {
    const r = await signalled(sets());
    expect(r.errors).toEqual([]);
    expect(r.engine.live().map((p) => [p.state, p.rules, p.stopPct, p.targetPct])).toEqual([
      ['OPEN', rulesOf(sets()[0]!.signal), 1, 3],
      ['OPEN', rulesOf(signal), 0.75, 1.5],
    ]);
    expect(r.db.journal({ mode: 'PAPER' }).filter((x) => x.kind === 'TAKEN').map((x) => x.reason.slice(0, 24)).sort()).toEqual(['By the default rules. LO', 'By the tuned rules. LONG']);
  });
  it('G4 counts the trades of both sets together', async () => {
    const open = await signalled(sets({ max_open_positions: 1 }));
    expect(open.engine.live()).toHaveLength(1);
    expect(open.db.journal({ mode: 'PAPER' }).find((x) => x.kind === 'SKIPPED')).toMatchObject({ code: 'G4' });
    const day = await signalled(sets({ max_trades_per_day: 1, max_open_positions: 10 }));
    expect(day.db.journal({ mode: 'PAPER' }).find((x) => x.kind === 'SKIPPED')).toMatchObject({ code: 'G4', reason: expect.stringContaining('1 trades were already taken today') });
  });
  it('G5 still stops a second trade of the same set on the same stock', async () => {
    const r = await signalled(sets({ max_open_positions: 10, max_trades_per_day: 30 }));
    await r.engine.onCandles(STOCK_WATCH, candlesToSignal(0));
    expect(r.engine.live()).toHaveLength(2);
    expect(r.db.journal({ mode: 'PAPER' }).filter((x) => x.kind === 'SKIPPED').map((x) => x.code)).toEqual(['G5', 'G5']);
  });
  it('an opposite signal of one set closes only the trade of that set', async () => {
    const both = sets({ max_open_positions: 10, max_trades_per_day: 30 });
    const r = await signalled(both);
    // The tuned set has no signal on this candle, because its last entry was earlier.
    both[0]!.signal = { ...both[0]!.signal, entry_to: '09:45' };
    r.db.savePosition({ ...r.engine.live()[0]!, rules: rulesOf(both[0]!.signal) });
    r.setTime('13:50');
    await r.engine.onCandles(STOCK_WATCH, candlesToSignal(2));
    await fill(r);
    const longs = r.db.positions('PAPER').filter((p) => p.direction === 'LONG');
    expect(longs.map((p) => p.exitReason)).toEqual([null, 'OPPOSITE_SIGNAL']);
  });
  it('a trade from before, made with other rules, is closed by an opposite signal of the default set', async () => {
    const r = await signalled([]);
    r.db.savePosition({ ...r.engine.live()[0]!, rules: 'own values' });
    const again = paperRig({ db: r.db, sets: sets(), at: '13:50' });
    await again.tick(STOCK.id, PRICE, 5);
    await again.engine.onCandles(STOCK_WATCH, candlesToSignal(2));
    await fill(again);
    expect(again.db.positions('PAPER')[0]).toMatchObject({ direction: 'LONG', exitReason: 'OPPOSITE_SIGNAL' });
  });
  it('one daily loss limit covers both: reaching it closes the trades of both', async () => {
    const shared = { max_daily_loss_pct: 0.5, max_position_pct: 100, max_open_positions: 10 };
    const r = await signalled(sets(shared), { limits: shared });
    expect(r.engine.live()).toHaveLength(2);
    // Above both stop-losses, so only the shared limit can close them.
    await r.tick(STOCK.id, PRICE - 600, 5);
    await fill(r);
    expect(r.db.positions('PAPER').map((p) => p.exitReason)).toEqual(['DAILY_LOSS', 'DAILY_LOSS']);
  });
  it('REPLAY plays the same with and without the two sets', async () => {
    const [plain, both] = [replayRig(), replayRig({ sets: sets() })];
    await plain.playAll();
    await both.playAll();
    const of = (r: ReturnType<typeof replayRig>) => r.db.positions('REPLAY').map(({ id: _id, ...p }) => p);
    expect(of(both)).toEqual(of(plain));
  });
});

describe('D78 in the running app', () => {
  const paper = async (o: Parameters<typeof paperServer>[0]) => {
    const p = await paperServer(o);
    closers.push(p.close);
    return p;
  };
  it('on one day each set takes its own NIFTY trade, and the screens tell them apart', async () => {
    const p = await paper({ at: '09:44', day: '2026-12-23', watch: { indices: ['NIFTY'], stocks: [] } });
    p.rt.changeSetting('paper', { ...p.rt.getSettings().paper, capital_rupees: 1_000_000, max_daily_loss_pct: 20, max_open_positions: 10, max_trades_per_day: 30 });
    expect(p.rt.changeStrategy('both', undefined).errors).toEqual({});
    expect(p.rt.getSettings()).toMatchObject({ strategy: { switchDaily: false, both: true }, signal: { ema_fast: 9 }, paper: { stop_loss_pct_options: 25, capital_rupees: 1_000_000, max_open_positions: 10 } });
    expect(p.rt.settingsPage().inRupees.paper).toMatchObject({ daily: 20_000_000, optionsAtOnce: 4 });
    await p.rt.switchMode('PAPER');
    await p.zerodhaLogin();
    await p.step();
    await vi.waitFor(() => expect(p.kite.subscribed.get(256265)).toBe('full'), WAIT);
    await p.candleCloses('09:45');
    await vi.waitFor(() => expect(p.rt.state().open.map((x) => [x.state, x.set])).toEqual([['OPEN', 'default']]), WAIT);
    await p.candleCloses('10:45');
    await vi.waitFor(() => expect(p.rt.state().open.map((x) => [x.state, x.set])).toEqual([['OPEN', 'default'], ['OPEN', 'tuned']]), WAIT);
    expect(p.db.positions('PAPER').map((x) => [x.direction, x.stopPct, x.targetPct])).toEqual([['SHORT', 25, 50], ['SHORT', 60, 300]]);
    expect(p.rt.state().watching[0]!.text).toMatch(/^Default rules: .+\. Tuned rules: SHORT signal on this candle\. Shraddha 1: /);
    await p.rt.setKill(true);
    await vi.waitFor(() => expect(p.rt.state().closed).toHaveLength(2), WAIT);
    const results = p.rt.results().paper;
    expect(results.splits.set!.map((x) => [x.name, x.trades]).sort()).toEqual([['default', 1], ['tuned', 1]]);
    // D86: each set has its own figures, and together they are the figures of all trades.
    const { default: base, tuned } = results.sets!;
    expect([base.trades, tuned.trades, base.net + tuned.net, base.wins + tuned.wins, base.losses + tuned.losses]).toEqual([1, 1, results.net, results.wins, results.losses]);
    expect(results.list.map((t) => t.set).sort()).toEqual(['default', 'tuned']);
    expect(p.kite.writes()).toEqual([]);
  }, 40_000);
  it('its values are locked, other PAPER limits are not, and a PAPER test cannot run at the same time', async () => {
    const { rt } = await paper({ at: '10:00' });
    rt.changeStrategy('both', undefined);
    const now = rt.getSettings();
    expect(Object.keys(rt.changeSetting('signal', { ...rt.strategySets.tuned!.signal }).errors)).toContain('ema_fast');
    expect(Object.keys(rt.changeSetting('paper', { ...now.paper, stop_loss_pct_options: 60 }).errors)).toEqual(['stop_loss_pct_options']);
    expect(rt.changeSetting('paper', { ...now.paper, max_trades_per_day: 30 }).errors).toEqual({});
    expect(rt.changeSetting('tests', { ...now.tests, vwap_exit_on: true }).errors['vwap_exit_on']).toContain('both sets are in use');
    expect(rt.changeStrategy('default', undefined).settings.strategy).toEqual({ switchDaily: false, named: ['shraddha-1', 'shraddha-2', 'shraddha-3'] });
    expect(rt.changeSetting('tests', { ...now.tests, vwap_exit_on: true }).errors).toEqual({});
    expect(rt.changeStrategy('both', undefined).errors['use']).toContain('A PAPER test is on');
  });
  it('D104: LIVE can run both once each has a PAPER record of its own, and nothing is added while it is on', async () => {
    const s = await liveServer();
    closers.push(s.close);
    s.rt.changeStrategy('both', undefined);
    const l4 = () => s.rt.liveInfo().checks.find((c) => c.id === 'L4')!;
    // The default set has its record. The tuned one has none, so it speaks for both.
    expect(l4()).toMatchObject({ pass: false, detail: expect.stringContaining('The tuned rules, the weaker of the two: 0 days') });
    expect(await s.goLive()).toMatchObject({ ok: false, why: expect.stringMatching(/^L4/) });
    const rules = rulesOf({ ...s.rt.strategySets.tuned!.signal, square_off: strategy.signal.square_off });
    for (let n = 0; n < 30; n += 1) s.db.savePosition(closedPosition(100 + n, `2026-11-${String(1 + (n % 10)).padStart(2, '0')}`, { rules }));
    expect(l4()).toMatchObject({ pass: false, detail: expect.stringContaining('Now open Results') });
    s.rt.paperResultsSeen();
    expect(l4().pass).toBe(true);
    expect(await s.goLive()).toEqual({ ok: true });
    expect(s.rt.changeStrategy('both', undefined).errors['use']).toContain('LIVE is on');
  }, 30_000);
  it('D104: in LIVE two sets never hold the same stock, and the limits are shared', async () => {
    const s = await liveServer();
    closers.push(s.close);
    s.rt.changeSetting('live', { ...LIVE_LIMITS, capital_rupees: 50_000, max_position_pct: 70, risk_per_trade_pct: 5 });
    // Made-up: the tuned set fires on the same candle as the default one.
    s.rt.strategySets.tuned!.signal = { ...strategy.signal, adx_min: 19 };
    s.rt.changeStrategy('both', undefined);
    expect(await s.goLive()).toEqual({ ok: true });
    await s.step();
    await vi.waitFor(() => expect(s.kite.subscribed.get(111)).toBe('full'), WAIT);
    await signalNow(s);
    await vi.waitFor(() => expect(s.db.journal({ mode: 'LIVE' }).map((x) => x.code ?? x.kind).sort()).toEqual(['G5', 'TAKEN']), WAIT);
    // One entry and its stop-loss order, not two of each. Stop and target are the LIVE ones for either set.
    await vi.waitFor(() => expect(s.kite.state.orders.map((o) => `${o.order_type} ${o.transaction_type}`)).toEqual(['LIMIT BUY', 'SL SELL']), WAIT);
    expect(s.db.livePositions('LIVE')).toMatchObject([{ stopPct: LIVE_LIMITS.stop_loss_pct_stocks, targetPct: LIVE_LIMITS.target_pct_stocks }]);
  }, 30_000);
  it('PAPER may send 1,000 order requests a day before the kill switch, and the LIVE number stays 100', async () => {
    expect(strategy.execution).toMatchObject({ max_order_requests_per_day: 100, paper_max_order_requests_per_day: 1000 });
    for (const [used, killed] of [[100, false], [999, false], [1000, true]] as const) {
      const p = await paper({ at: '13:44' });
      p.db.setKv('order-requests:PAPER:2026-12-22', used);
      await p.rt.switchMode('PAPER');
      await p.zerodhaLogin();
      await p.step();
      await vi.waitFor(() => expect(p.kite.subscribed.get(111)).toBe('full'), WAIT);
      await p.candleCloses('13:45');
      await vi.waitFor(() => expect(p.db.positions('PAPER')).toHaveLength(1), WAIT);
      expect(p.rt.state().kill.on).toBe(killed);
    }
  }, 30_000);
  it('Results tells old trades apart too, from the rules stored on them', async () => {
    const p = await paper({ at: '10:00' });
    const tuned = rulesOf({ ...p.rt.strategySets.tuned!.signal, square_off: strategy.signal.square_off });
    p.db.savePosition(closedPosition(1, '2026-12-21', { rules: tuned }));
    p.db.savePosition(closedPosition(2, '2026-12-21'));
    p.db.savePosition(closedPosition(3, '2026-12-21', { rules: 'own values' }));
    expect(p.rt.results().paper.splits.set!.map((x) => x.name).sort()).toEqual(['default', 'other', 'tuned']);
  });
});
