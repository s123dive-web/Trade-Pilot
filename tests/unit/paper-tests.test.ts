// O13, O14 and S11 on the whole engine and the real server, on the mock Kite. All prices are made-up.
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { scan } from '../../core/signals.ts';
import { fromIst } from '../../core/time.ts';
import type { Candle, PaperTests } from '../../core/types.ts';
import { candlesToSignal, NIFTY_WATCH, paperRig, replayRig, STOCK, STOCK_WATCH } from '../fixtures/harness.ts';
import { closedPosition, LIVE_LIMITS, liveServer } from '../fixtures/live.ts';
import { closers, codes, inTrade, orders, signal, start, WAIT } from '../fixtures/live-steps.ts';
import { answerKey, strategy } from '../fixtures/load.ts';
import { paperServer } from '../fixtures/paper.ts';

const OFF = strategy.paper_tests;
const PAUSE: PaperTests = { ...OFF, pause_on: true, pause_from: '13:30', pause_to: '14:00' };
const VWAP: PaperTests = { ...OFF, vwap_exit_on: true };
const LONG = candlesToSignal(0);
const PRICE = 152_000;
/** One more candle, without volume, that closes this many paise from VWAP. VWAP itself then stays where it was. */
const nextCandle = (from: number, list = LONG): Candle[] => {
  const vwap = scan(list, true, strategy.signal).at(-1)!.vwap!;
  const close = (from < 0 ? Math.floor(vwap * 100) : Math.ceil(vwap * 100)) + from;
  return [...list, { ts: list.at(-1)!.ts + 900_000, open: close, high: close, low: close, close, volume: 0 }];
};
type Rig = ReturnType<typeof paperRig>;
const buy = async (tests: PaperTests): Promise<Rig> => {
  const r = paperRig({ tests });
  await r.tick(STOCK.id, PRICE, 5);
  await r.engine.onCandles(STOCK_WATCH, LONG);
  await r.tick(STOCK.id, PRICE, 5);
  return r;
};
const settle = async (r: Rig) => {
  for (let n = 0; n < 3; n += 1) {
    await r.tick(STOCK.id, PRICE, 5);
    await r.wait(1500);
  }
};
const why = (r: Rig) => r.db.positions('PAPER').map((p) => p.exitReason);

describe('T1 midday pause', () => {
  it('a signal inside the pause opens nothing, before any gate, and says why', async () => {
    const r = await buy(PAUSE);
    expect(r.db.positions('PAPER')).toEqual([]);
    const [row] = r.db.journal({ mode: 'PAPER' });
    expect(row).toMatchObject({ kind: 'SKIPPED', code: 'PAUSE', gates: null, reason: expect.stringContaining('no new trades from 13:30 to 14:00 (midday pause test)') });
    // Not taken later: the pause ends and the next candle has no fresh signal.
    r.setTime('14:01');
    await r.engine.onCandles(STOCK_WATCH, nextCandle(100));
    expect(r.db.positions('PAPER')).toEqual([]);
  });
  it('outside the pause a trade opens and carries the mark with the times in use', async () => {
    const r = await buy({ ...PAUSE, pause_from: '11:30', pause_to: '13:00' });
    expect(r.db.positions('PAPER')).toMatchObject([{ state: 'OPEN', test: 'pause 11:30-13:00' }]);
  });
  it('an opposite signal inside the pause still closes the open trade, and opens nothing', async () => {
    const r = await buy({ ...PAUSE, pause_from: '13:00', pause_to: '13:31' });
    await r.engine.onCandles(STOCK_WATCH, candlesToSignal(2));
    await settle(r);
    expect(why(r)).toEqual(['OPPOSITE_SIGNAL']);
    expect(r.db.journal({ mode: 'PAPER' }).filter((x) => x.kind === 'SKIPPED').map((x) => x.code)).toEqual(['PAUSE']);
  });
});

describe('T2 VWAP exit', () => {
  it('a close on the wrong side of VWAP closes a marked trade, with the reason in words', async () => {
    const r = await buy(VWAP);
    expect(r.engine.live()).toMatchObject([{ state: 'OPEN', test: 'vwap-exit' }]);
    r.setTime('14:00');
    await r.engine.onCandles(STOCK_WATCH, nextCandle(-1));
    await settle(r);
    expect(why(r)).toEqual(['VWAP']);
    expect(r.db.journal({ mode: 'PAPER' })[0]!.reason).toContain('because a 15-minute candle closed on the other side of VWAP (PAPER test)');
  });
  it('a close on the right side keeps the trade', async () => {
    const r = await buy(VWAP);
    r.setTime('14:00');
    await r.engine.onCandles(STOCK_WATCH, nextCandle(1));
    await settle(r);
    expect(why(r)).toEqual([null]);
  });
  it('the candle that raised the entry never closes the trade, even read again with another close', async () => {
    const r = await buy(VWAP);
    const [bad] = nextCandle(-1).slice(-1);
    await r.engine.onCandles(STOCK_WATCH, [...LONG.slice(0, -1), { ...bad!, ts: LONG.at(-1)!.ts }]);
    await settle(r);
    expect(why(r)).toEqual([null]);
  });
  it('a trade keeps its rule after the test is switched off, and one opened without it never gets it', async () => {
    const marked = await buy(VWAP);
    marked.tests.vwap_exit_on = false;
    const plain = await buy(OFF);
    plain.tests.vwap_exit_on = true;
    for (const r of [marked, plain]) {
      r.setTime('14:00');
      await r.engine.onCandles(STOCK_WATCH, nextCandle(-1));
      await settle(r);
    }
    expect([why(marked), why(plain)]).toEqual([['VWAP'], [null]]);
    expect(plain.db.positions('PAPER')[0]).not.toHaveProperty('test');
  });
  it('an option trade gets no mark and is not touched', async () => {
    const r = paperRig({ tests: VWAP });
    r.market.chain = ['CE', 'PE'].map((t) => ({ id: `NFO:MADE${t}`, token: 1, symbol: `MADE${t}`, exchange: 'NFO', kind: 'OPTION', underlying: 'NIFTY', lotSize: 65, tickPaise: 5, expiry: '2026-12-29', strikePaise: 152_000, optionType: t as 'CE' }));
    const q = (id: string, p: number) => r.tick(id, p, 5);
    await q('NFO:MADECE', 15_000);
    await q(NIFTY_WATCH.instrument.id, PRICE);
    await r.engine.onCandles(NIFTY_WATCH, LONG);
    await q('NFO:MADECE', 15_000);
    expect(r.engine.live()).toMatchObject([{ state: 'OPEN', instrument: { kind: 'OPTION' } }]);
    expect(r.engine.live()[0]).not.toHaveProperty('test');
    r.setTime('14:00');
    await r.engine.onCandles(NIFTY_WATCH, nextCandle(-1));
    expect(r.engine.live()).toMatchObject([{ state: 'OPEN', exitReason: null }]);
  });
});

describe('S11: a PAPER test never changes a REPLAY or LIVE trade', () => {
  /** What REPLAY gave before change request 1, without the rows of the gates added since (G11, G12). */
  const before = JSON.parse(readFileSync('tests/fixtures/replay-before-change-1.json', 'utf8')) as { positions: unknown[]; journal: unknown[]; events: string[] };
  it.each([['both off', undefined], ['T1 on all day', { ...PAUSE, pause_from: '09:00', pause_to: '15:30' }], ['T2 on', VWAP]] as const)('N8.3: REPLAY gives the same signals, trades, reasons and results as before, %s', async (_name, tests) => {
    const rig = replayRig(tests ? { tests } : {});
    await rig.playAll();
    expect(rig.db.positions('REPLAY').map(({ id: _i, ...p }) => p)).toEqual(before.positions);
    const journal = rig.db.journal({ mode: 'REPLAY' }).reverse();
    expect(journal.map(({ positionId: _p, id: _i, aiText: _a, gates, ...r }) => ({ ...r, gates: gates?.filter((g) => g.id !== 'G11' && g.id !== 'G12').map((g) => `${g.id} ${g.pass} ${g.detail}`) ?? null }))).toEqual(before.journal);
    expect(journal.flatMap((r) => r.gates?.filter((g) => g.id === 'G11') ?? []).every((g) => g.pass && g.detail === 'not checked in REPLAY')).toBe(true);
    expect(rig.db.events('REPLAY', 1000).reverse().map((e) => e.text)).toEqual(before.events);
    expect(answerKey.signals).toHaveLength(3);
  });
  it('LIVE: with a test in the saved settings, an open trade is managed as with it off, and L4 stops new ones', async () => {
    const s = await inTrade();
    expect(s.db.positions('LIVE')[0]).not.toHaveProperty('test');
    const { kite, db } = s;
    await s.rt.stop();
    for (const tests of [VWAP, { ...PAUSE, pause_from: '09:00', pause_to: '15:30' }]) {
      // Written past the server's own refusal, as a damaged or edited database would.
      db.setKv('settings', { ...db.getKv<object>('settings')!, tests });
      const again = await liveServer({ at: '13:46', kite, db, ready: false });
      closers.push(again.close);
      expect(again.rt.currentMode().mode).toBe('LIVE');
      expect(again.rt.liveInfo().checks[3]).toMatchObject({ pass: false, detail: 'A PAPER test is on. Turn it off in Settings first.' });
      // A close far under VWAP.
      kite.state.editCandles = (list) => list.map((c) => (c.ts === fromIst('2026-12-22', '13:45') ? { ...c, open: 151_900, high: 151_900, low: 151_900, close: 151_900, volume: 1 } : c));
      again.live.price = PRICE;
      await again.step();
      await again.candleCloses('14:00');
      expect(again.db.livePositions('LIVE')).toMatchObject([{ state: 'OPEN', exitReason: null }]);
      expect(orders(again)).toEqual(['LIMIT BUY 32 COMPLETE', 'SL SELL 32 TRIGGER PENDING']);
      await again.rt.stop();
    }
  }, 40_000);
});

describe('PAPER tests in Settings', () => {
  const paper = async () => {
    const s = await paperServer({ at: '13:44' });
    closers.push(s.close);
    return s;
  };
  it('item 1 and the times: both on, a bad time, an empty time and a turned-round pause are refused', async () => {
    const { rt } = await paper();
    const save = (v: object) => rt.changeSetting('tests', { ...rt.getSettings().tests, ...v }).errors;
    expect(save({ vwap_exit_on: true })).toEqual({});
    expect(save({ pause_on: true, pause_from: '11:30', pause_to: '13:00' })).toEqual({ pause_on: 'Turn the other test off first, so the results can be told apart.' });
    expect(save({ pause_on: true, pause_from: '', pause_to: '25:00' })).toEqual({ pause_from: 'Enter a time as HH:MM', pause_to: 'Enter a time as HH:MM' });
    expect(save({ pause_from: '13:00', pause_to: '13:00' })).toEqual({ pause_from: 'The start must be before the end' });
    expect(save({ pause_on: 'yes' })).toEqual({ pause_on: 'Choose on or off' });
    expect(rt.getSettings().tests).toEqual(VWAP);
    expect(save({ vwap_exit_on: false, pause_on: true, pause_from: '11:30', pause_to: '13:00' })).toEqual({});
    expect(rt.state().feed[0]!.text).toContain('PAPER test: Midday pause off to on. PAPER test: Pause from (IST) empty to 11:30');
  });
  it('item 3: not while the daily switch is on, and the switch not while a test is on; the other buttons leave the test alone', async () => {
    const { rt } = await paper();
    const on = () => rt.changeSetting('tests', VWAP).errors;
    expect(rt.changeStrategy('switch', undefined).errors).toEqual({});
    expect(on()).toEqual({ vwap_exit_on: expect.stringContaining('while the daily switch is on') });
    expect(rt.changeStrategy('default', undefined).errors).toEqual({});
    expect(on()).toEqual({});
    expect(rt.changeStrategy('switch', undefined).errors).toEqual({ use: expect.stringContaining('A PAPER test is on') });
    expect(rt.changeStrategy('tuned', undefined).errors).toEqual({});
    expect(rt.getSettings().tests).toEqual(VWAP);
  });
  it('item 3: not while LIVE is on, and not while a LIVE trade is open', async () => {
    const s = await start();
    expect(s.rt.changeSetting('tests', VWAP).errors).toEqual({ vwap_exit_on: expect.stringContaining('while LIVE is on') });
    await s.rt.switchMode('PAPER');
    s.db.savePosition({ ...closedPosition(1, '2026-12-22', { mode: 'LIVE' }), state: 'OPEN', closedAt: null, exitReason: null });
    expect(s.rt.changeSetting('tests', PAUSE).errors).toEqual({ pause_on: expect.stringContaining('while a LIVE trade is open') });
    expect(s.rt.getSettings().tests).toEqual(OFF);
    // Saving with both off changes nothing that matters, so it works.
    expect(s.rt.changeSetting('tests', OFF).errors).toEqual({});
  }, 20_000);
  it('item 5: a test that is on keeps LIVE shut, and marked trades are counted apart', async () => {
    const s = await liveServer();
    closers.push(s.close);
    const l4 = () => s.rt.liveInfo().checks[3]!;
    expect(l4().pass).toBe(true);
    s.db.savePosition(closedPosition(60, '2026-11-20', { test: 'vwap-exit', net: -500_000 }));
    expect(l4()).toMatchObject({ pass: true, detail: expect.stringContaining('30 closed trades, net ₹30.00 after charges. You opened the PAPER results. Not counted: 1 closed') });
    expect(s.rt.changeSetting('tests', VWAP).errors).toEqual({});
    expect(l4()).toMatchObject({ pass: false, detail: 'A PAPER test is on. Turn it off in Settings first.' });
    expect(await s.goLive()).toEqual({ ok: false, why: expect.stringMatching(/^L4/) });
    expect(s.rt.changeSetting('tests', OFF).errors).toEqual({});
    expect(await s.goLive()).toEqual({ ok: true });
  });
  it('N8.4: settings and trades saved the old way load as they were, and the L4 count goes on', async () => {
    const s = await liveServer();
    closers.push(s.close);
    const { tests: _none, ...old } = s.rt.getSettings();
    s.db.setKv('settings', old);
    // The rules of the default set as main fa8d3a4 stored them.
    const rules = 'adx_min=20 adx_period=14 ema_fast=9 ema_slow=21 entry_from=09:45 entry_to=14:45 long_rsi_max=70 long_rsi_min=55 rsi_period=14 short_rsi_max=45 short_rsi_min=30 square_off=15:10 warmup_trading_days=5';
    s.db.savePosition(closedPosition(70, '2026-11-20', { rules }));
    const again = await paperServer({ at: '13:44', db: s.db, kite: s.kite });
    closers.push(again.close);
    expect(again.rt.getSettings()).toEqual({ ...old, tests: OFF });
    expect(again.rt.getSettings().live).toEqual(LIVE_LIMITS);
    expect(again.rt.liveInfo().checks[3]!.detail).toContain('31 closed trades');
    expect(again.rt.results().paper.splits).not.toHaveProperty('test');
  });
});

describe('G11 on the mock Kite', () => {
  const paper = async (watch?: { indices: string[]; stocks: string[] }) => {
    const s = await paperServer({ at: '13:44', ...(watch ? { watch } : {}) });
    closers.push(s.close);
    await s.rt.switchMode('PAPER');
    await s.zerodhaLogin();
    await s.step();
    return s;
  };
  const rows = (s: Awaited<ReturnType<typeof paper>>) => s.db.journal({ mode: 'PAPER' });
  it('PAPER: one request for all watched stocks, the limits in Activity, and the trade opens', async () => {
    const s = await paper({ indices: [], stocks: ['MADEUP', 'MADEUP2'] });
    s.kite.state.circuit = () => ({ upper_circuit_limit: 1700.5, lower_circuit_limit: 1300.25 });
    await s.candleCloses('13:45');
    await vi.waitFor(() => expect(s.rt.state().open).toMatchObject([{ symbol: 'MADEUP' }]), WAIT);
    expect(s.rt.state().feed.map((e) => e.text)).toContain('MADEUP: all gates passed. Circuit limits today: ₹1,300.25 to ₹1,700.50');
    expect(s.kite.requests.filter((r) => r.path === '/quote')).toHaveLength(1);
    expect(s.kite.writes()).toEqual([]);
  }, 20_000);
  it.each([
    ['too near the lower limit', () => ({ upper_circuit_limit: 1700, lower_circuit_limit: 1510 }), 'is 2% or less from the lower circuit limit of ₹1,510.00'],
    ['Kite has nothing about the stock', () => null, 'the circuit limits of MADEUP are not known'],
    ['the fields are missing', () => ({}), 'the circuit limits of MADEUP are not known'],
    ['the limits are 0', () => ({ upper_circuit_limit: 0, lower_circuit_limit: 0 }), 'the circuit limits of MADEUP are not known'],
    ['the limits are text', () => ({ upper_circuit_limit: '1700', lower_circuit_limit: '1300' }), 'the circuit limits of MADEUP are not known'],
  ])('PAPER: %s, so the trade is skipped at G11', async (_name, circuit, reason) => {
    const s = await paper();
    s.kite.state.circuit = circuit;
    await s.candleCloses('13:45');
    await vi.waitFor(() => expect(rows(s)).toMatchObject([{ code: 'G11', reason: expect.stringContaining(reason) }]), WAIT);
    expect(s.db.positions('PAPER')).toEqual([]);
  }, 20_000);
  it('a request that fails skips the trade, says so, and a dead login asks for a new one', async () => {
    const s = await paper();
    s.kite.state.quoteTrouble = { status: 503, error_type: 'NetworkException' };
    await s.candleCloses('13:45');
    await vi.waitFor(() => expect(rows(s).map((r) => r.code)).toEqual(['G11']), WAIT);
    expect(s.rt.state().feed.map((e) => e.text)).toContainEqual(expect.stringMatching(/^The circuit limits could not be read/));
    const dead = await paper();
    dead.kite.state.quoteTrouble = { status: 403, error_type: 'TokenException' };
    await dead.candleCloses('13:45');
    await vi.waitFor(() => expect(dead.rt.state().conditions.map((c) => c.id)).toContain('NEEDS_LOGIN'), WAIT);
    expect(dead.db.positions('PAPER')).toEqual([]);
  }, 20_000);
  it('an index trade does not ask for circuit limits', async () => {
    const s = await paper({ indices: ['NIFTY'], stocks: [] });
    await s.candleCloses('13:45');
    await vi.waitFor(() => expect(s.rt.state().open).toMatchObject([{ state: 'OPEN' }]), WAIT);
    expect(s.kite.requests.some((r) => r.path === '/quote')).toBe(false);
  }, 20_000);
  it('LIVE: limits that are not known send no order', async () => {
    const s = await start();
    s.kite.state.circuit = () => null;
    await signal(s);
    await vi.waitFor(() => expect(codes(s)).toEqual(['G11']), WAIT);
    expect(s.kite.orderCalls()).toEqual([]);
  }, 20_000);
});
