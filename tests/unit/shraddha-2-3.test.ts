// O17: the owner's strategies "Shraddha 2 Jurik" (D105) and "Shraddha 3 Stocks" (D106). All prices are made-up.
import { afterEach, describe, expect, it } from 'vitest';
import { insurers, pickInsured } from '../../core/contracts.ts';
import { dayBreakWaiting, daysBefore, openingBreak, type DayBreakRules } from '../../core/day-break.ts';
import { hourCandles, jurikCheck, jurikRows, type JurikRules } from '../../core/jurik.ts';
import { checkNamedRules, covers, namedText } from '../../core/named.ts';
import { profitFactor, summarise } from '../../core/results.ts';
import { DAY as DAY_MS, fromIst, istDate, istTime, MINUTE } from '../../core/time.ts';
import type { Candle, Instrument } from '../../core/types.ts';
import { KiteApi } from '../../brokers/kite/api.ts';
import { KiteHttp } from '../../brokers/kite/http.ts';
import { playHistory } from '../../engine/history-run.ts';
import type { Position, RuleSet } from '../../engine/types.ts';
import { loadNamed, loadPastValues } from '../../server/config.ts';
import { engineCfg, NIFTY, NIFTY_WATCH, paperRig, replayRig, STOCK_WATCH } from '../fixtures/harness.ts';
import { mockKite } from '../fixtures/mock-kite.ts';
import { paperServer, STOCK_TOKEN } from '../fixtures/paper.ts';

const files = loadNamed();
const jurik = files[1]!.rules as JurikRules;
const stocks = files[2]!.rules as DayBreakRules;
const DAY = '2026-12-22';
const dayBefore = (n: number): string => istDate(fromIst(DAY, '12:00') - n * DAY_MS);
const candle = (ts: number, open: number, close: number, wick = 0): Candle => ({ ts, open, close, high: Math.max(open, close) + wick, low: Math.min(open, close) - wick, volume: 100 });
const { signal, limits } = engineCfg({ capital_rupees: 1_000_000, max_open_positions: 10, max_trades_per_day: 30, max_position_pct: 100 });

/** 24 days of 25 candles that drift one way, then today the other way. up: today rises. */
function turn(up: boolean, today: number): Candle[] {
  const out: Candle[] = [];
  let p = 2_400_000;
  const move = up ? 1 : -1;
  for (let n = 24; n >= 0; n -= 1) {
    for (let i = 0; i < (n === 0 ? today : 25); i += 1) {
      const open = p;
      p += n === 0 ? move * 2500 : -move * 150;
      out.push(candle(fromIst(dayBefore(n), '09:15') + i * 15 * MINUTE, open, p, 100));
    }
  }
  return out;
}
/** How many candles of today there are when the signal comes. */
const firstSignal = (up: boolean): number => [...Array(23).keys()].map((n) => n + 1).find((n) => jurikCheck(turn(up, n), jurik).signal !== 'NONE')!;

describe('Shraddha 2: the rule', () => {
  it('is what the owner told: length 9, phase 0.15, MACD 12 26 9, NIFTY only', () => {
    expect(jurik).toMatchObject({ kind: 'jurik', name: 'Shraddha 2 Jurik', indices: ['NIFTY'], length: 9, phase: 0.15, macd: [12, 26, 9], trail_points: 100, risk_pct: 1 });
  });
  it('1-hour candles start at 9:15, and the last one has 15 minutes', () => {
    const hours = hourCandles(turn(true, 6));
    const day = hours.filter((c) => istDate(c.ts) === dayBefore(1));
    expect(day.map((c) => istTime(c.ts))).toEqual(['09:15', '10:15', '11:15', '12:15', '13:15', '14:15', '15:15']);
    const four = turn(true, 6).filter((c) => istDate(c.ts) === dayBefore(1)).slice(0, 4);
    expect(day[0]).toEqual({ ts: four[0]!.ts, open: four[0]!.open, close: four[3]!.close, high: Math.max(...four.map((c) => c.high)), low: Math.min(...four.map((c) => c.low)), volume: 400 });
  });
  it('the line and MACD are the formulas of the chart', () => {
    const rows = jurikRows([100, 110, 121].map((close, n) => candle(n, close, close)), jurik);
    // beta = 0.45 × 8 / (0.45 × 8 + 2) = 0.642857, alpha = beta ^ 0.15 = 0.935885
    expect(rows[1]!.line).toBeCloseTo(100.6412, 3);
    expect(rows[2]!.line).toBeCloseTo(101.9464, 3);
    expect(rows[1]!.macd).toBeCloseTo(10 * (2 / 13 - 2 / 27), 8);
    expect(rows[1]!.macdSignal).toBeCloseTo(rows[1]!.macd * 0.2, 8);
  });
  it('signals once, at the hour both turn: up is LONG, down is SHORT', () => {
    for (const up of [true, false]) {
      const n = firstSignal(up);
      const c = jurikCheck(turn(up, n), jurik);
      expect(c.signal).toBe(up ? 'LONG' : 'SHORT');
      expect(c.last).toMatchObject({ green: up });
      expect(n % 4).toBe(0);
      expect(c.last!.macd > c.last!.macdSignal).toBe(up);
      expect(jurikCheck(turn(up, n + 4), jurik).signal, 'the next hour').toBe('NONE');
      expect(jurikCheck(turn(up, n - 1), jurik).signal, 'inside the hour').toBe('NONE');
    }
  });
  it('no signal with too few candles', () => {
    const n = firstSignal(true);
    const few = turn(true, n).slice(-(10 * 25 + n));
    expect(jurikCheck(few, jurik)).toMatchObject({ short: true, signal: 'NONE' });
    expect(jurikCheck([], jurik).signal).toBe('NONE');
  });
});

const option = (type: 'CE' | 'PE', strike: number, o: Partial<Instrument> = {}): Instrument => ({ id: `NFO:${type}${strike}`, token: strike + (type === 'CE' ? 1 : 2), symbol: `NIFTY${strike}${type}`, exchange: 'NFO', kind: 'OPTION', underlying: 'NIFTY', lotSize: 65, tickPaise: 5, expiry: '2026-12-29', strikePaise: strike * 100, optionType: type, ...o });
const chain = [23_800, 23_900, 24_000, 24_100, 24_200].flatMap((s) => [option('CE', s), option('PE', s)]);

describe('Shraddha 2: the option', () => {
  const spot = 2_402_000;
  it('looks at in-the-money insurers of the nearest expiry only', () => {
    const later = option('PE', 24_100, { id: 'later', expiry: '2027-01-05' });
    expect(insurers([...chain, later], 'NIFTY', 'LONG', spot, DAY, 10).map((i) => i.symbol)).toEqual(['NIFTY24100PE', 'NIFTY24200PE']);
    expect(insurers(chain, 'NIFTY', 'SHORT', spot, DAY, 2).map((i) => i.symbol)).toEqual(['NIFTY24000CE', 'NIFTY23900CE']);
    expect(insurers(chain, 'NIFTY', 'LONG', spot, '2026-12-29', 10), 'never one that ends today').toEqual([]);
  });
  it('the busiest gives the strike; the option bought there is the one that equals future plus insurer', () => {
    const list = insurers(chain, 'NIFTY', 'LONG', spot, DAY, 10);
    const pick = pickInsured(chain, 'NIFTY', 'LONG', list, new Map([['NFO:PE24100', 10], ['NFO:PE24200', 90]]));
    expect(pick).toMatchObject({ ok: true, contract: { symbol: 'NIFTY24200CE' } });
    // At the end of the contract both give the same for every price of the index, apart from a fixed amount.
    const strike = 24_200;
    const gap = [23_000, 24_000, 24_200, 25_000].map((end) => end + Math.max(0, strike - end) - Math.max(0, end - strike));
    expect(new Set(gap).size).toBe(1);
  });
  it('without a known volume there is no trade and no guess', () => {
    const list = insurers(chain, 'NIFTY', 'LONG', spot, DAY, 10);
    for (const v of [new Map(), new Map([['NFO:PE24100', 0]])]) expect(pickInsured(chain, 'NIFTY', 'LONG', list, v)).toEqual({ ok: false, reason: expect.stringContaining('volume') });
    expect(pickInsured(chain, 'NIFTY', 'LONG', [], new Map()).ok).toBe(false);
    const noCall = chain.filter((i) => i.symbol !== 'NIFTY24100CE');
    expect(pickInsured(noCall, 'NIFTY', 'LONG', list, new Map([['NFO:PE24100', 5]]))).toEqual({ ok: false, reason: 'No NIFTY 24100 CE of 2026-12-29 in the instruments list' });
  });
});

const own = (rules: JurikRules | DayBreakRules): RuleSet => ({ name: rules.name, signal: { ...signal, entry_from: rules.entry_from, entry_to: rules.entry_to }, limits, named: rules });

describe('Shraddha 2: the trade', () => {
  const N = firstSignal(true);
  const candles = turn(true, N);
  const spot = candles.at(-1)!.close;
  const line = Math.round(jurikCheck(candles, jurik).last!.line);
  const near = Math.round(spot / 10_000) * 100;
  const [put, call] = [option('PE', near + 200), option('CE', near + 200)];
  const { trail_points: _, ...onLine } = jurik;
  async function rig(price = 20_000, rules: JurikRules = jurik) {
    const r = paperRig({ at: istTime(candles.at(-1)!.ts + 15 * MINUTE + 5000), sets: [own(rules)], limits });
    r.market.chain = [put, call, option('PE', near + 100), option('CE', near + 100)];
    (r.market as unknown as { volumes: unknown }).volumes = async () => new Map([[put.id, 500], [`NFO:PE${near + 100}`, 20]]);
    const prices = async (index: number, opt: number) => {
      await r.tick(NIFTY.id, index);
      for (const i of r.market.chain) await r.tick(i.id, opt, 5);
      await r.wait(1500);
    };
    await prices(spot, price);
    await r.engine.onCandles(NIFTY_WATCH, candles.slice(-N), candles);
    for (let n = 0; n < 4; n += 1) await prices(spot, price);
    return { ...r, prices, trade: () => r.db.positions('PAPER')[0]! };
  }
  it('buys the call at the busiest strike, with no target and the stop-loss 100 points away', async () => {
    const r = await rig();
    expect(r.errors).toEqual([]);
    expect(r.db.positions('PAPER')).toHaveLength(1);
    expect(r.trade()).toMatchObject({ state: 'OPEN', side: 'BUY', direction: 'LONG', instrument: { symbol: call.symbol }, targetPaise: null, byIndex: { stop: spot - 10_000, trail: 10_000, target: null }, rules: namedText(jurik) });
    expect(r.trade().profitCheck).toBeUndefined();
    const orders = (await r.broker.orders()).filter((o) => o.type === 'SL');
    expect(orders).toMatchObject([{ side: 'SELL', status: 'TRIGGER_PENDING' }]);
    expect(orders[0]!.triggerPaise).toBeGreaterThan(0);
    expect(r.trade().filledQty * (r.trade().entryPaise - r.trade().stopPaise)).toBeLessThanOrEqual(limits.capital_rupees);
  });
  it('a cheap option still gets a stop-loss order above zero', async () => {
    const r = await rig(2500);
    expect(spot - line).toBeGreaterThan(2500);
    expect(r.db.journal({ mode: 'PAPER' }).filter((j) => j.kind === 'SKIPPED').map((j) => j.reason)).toEqual([]);
    expect(r.trade()).toMatchObject({ state: 'OPEN', stopPaise: 250 });
  });
  it('D113: the stop-loss follows the best price at 100 points, and the line alone does not close the trade', async () => {
    const r = await rig();
    await r.prices(spot + 7000, 20_000);
    await r.prices(spot + 2000, 20_000);
    expect(r.trade()).toMatchObject({ state: 'OPEN', byIndex: { stop: spot - 3000 } });
    const next = turn(true, N + 4);
    await r.engine.onCandles(NIFTY_WATCH, next.slice(-N), next);
    expect(r.trade()).toMatchObject({ state: 'OPEN', byIndex: { stop: spot - 3000 } });
    await r.prices(spot - 2999, 19_000);
    expect(r.trade().state).toBe('OPEN');
    for (let n = 0; n < 4; n += 1) await r.prices(spot - 3000, 19_000);
    expect(r.trade()).toMatchObject({ state: 'CLOSED', exitReason: 'STOP' });
    const deep = await rig();
    await deep.prices(line - 1, 19_000);
    expect(deep.trade().state).toBe(line - 1 > spot - 10_000 ? 'OPEN' : 'EXITING');
  });
  it('without trail_points: one paisa above the line does nothing, touching it closes the trade', async () => {
    const r = await rig(20_000, onLine);
    await r.prices(line + 1, 19_000);
    expect(r.trade().state).toBe('OPEN');
    for (let n = 0; n < 4; n += 1) await r.prices(line, 19_000);
    expect(r.trade()).toMatchObject({ state: 'CLOSED', exitReason: 'STOP' });
    expect((await r.broker.orders()).filter((o) => ['OPEN', 'TRIGGER_PENDING'].includes(o.status))).toEqual([]);
  });
  it('without trail_points: the stop-loss follows the line every hour, and stays where it is inside the hour', async () => {
    const r = await rig(20_000, onLine);
    await r.engine.onCandles(NIFTY_WATCH, [], turn(true, N + 1));
    await r.engine.onCandles(NIFTY_WATCH, turn(true, N + 1).slice(-N), turn(true, N + 1));
    expect(r.trade().byIndex!.stop).toBe(line);
    const next = turn(true, N + 4);
    await r.engine.onCandles(NIFTY_WATCH, next.slice(-N), next);
    expect(r.trade().byIndex!.stop).toBe(Math.round(jurikCheck(next, jurik).last!.line));
    expect(r.trade().byIndex!.stop).toBeGreaterThan(line);
  });
  it('closes when MACD or the line turns the other way', async () => {
    const r = await rig();
    const fall = [...candles];
    for (let i = 0; i < 4; i += 1) fall.push(candle(fall.at(-1)!.ts + 15 * MINUTE, fall.at(-1)!.close, fall.at(-1)!.close - 30_000));
    await r.engine.onCandles(NIFTY_WATCH, fall.slice(-N), fall);
    for (let n = 0; n < 4; n += 1) await r.prices(spot, 19_000);
    expect(r.trade()).toMatchObject({ state: 'CLOSED', exitReason: 'OPPOSITE_SIGNAL' });
  });
  it('G5: a second index in the same direction is skipped, were BANKNIFTY in the file', async () => {
    const r = await rig(20_000, { ...jurik, indices: ['NIFTY', 'BANKNIFTY'] });
    const bank = { ...NIFTY, id: 'NSE:NIFTY BANK', token: 260105, symbol: 'NIFTY BANK', underlying: 'BANKNIFTY' };
    r.market.chain = r.market.chain.map((i) => ({ ...i, id: `B${i.id}`, underlying: 'BANKNIFTY' }));
    (r.market as unknown as { volumes: unknown }).volumes = async () => new Map([[`B${put.id}`, 500]]);
    await r.tick(bank.id, spot);
    for (const i of r.market.chain) await r.tick(i.id, 20_000, 5);
    await r.engine.onCandles({ underlying: 'BANKNIFTY', kind: 'INDEX', instrument: bank }, candles.slice(-N), candles);
    expect(r.db.positions('PAPER')).toHaveLength(1);
    expect(r.db.journal({ mode: 'PAPER' }).filter((j) => j.kind === 'SKIPPED')).toMatchObject([{ code: 'G5' }]);
  });
  it('D112: looks at NIFTY only', async () => {
    const r = await rig();
    await r.engine.onCandles({ ...NIFTY_WATCH, underlying: 'BANKNIFTY' }, candles.slice(-N), candles);
    expect(r.db.positions('PAPER')).toHaveLength(1);
    expect(r.db.journal({ mode: 'PAPER' }).filter((j) => j.kind === 'SKIPPED')).toEqual([]);
  });
  it('closes at 15:10 and never stays overnight', async () => {
    const r = await rig();
    r.setTime('15:10');
    for (let n = 0; n < 4; n += 1) await r.prices(spot, 21_000);
    expect(r.trade()).toMatchObject({ state: 'CLOSED', exitReason: 'TIME' });
  });
});

/** Five days that go from 100,000 paise to `to`. Yesterday's high or low is then `to` itself. */
function stockDays(to: number, from = 100_000): Candle[] {
  const out: Candle[] = [];
  for (let n = 5; n >= 1; n -= 1) for (let i = 0; i < 25; i += 1) {
    const at = (k: number) => Math.round(from + ((to - from) * Math.min(k, 100)) / 100);
    const k = (5 - n) * 25 + i;
    out.push(candle(fromIst(dayBefore(n), '09:15') + i * 15 * MINUTE, at(k), at(k + 1)));
  }
  return out;
}
const breaks = (candles: Candle[], price: number) => openingBreak(daysBefore(candles, stocks, DAY), price);

describe('Shraddha 3: the rule (D109)', () => {
  it('stocks only, as the market opens, stop-loss 0.5% and target 1%', () => {
    expect(stocks).toMatchObject({ momentum_days: 5, momentum_pct: 3, entry_from: '09:15', entry_to: '09:30', stop_pct: 0.5, target_pct: 1 });
    expect([covers(stocks, STOCK_WATCH), covers(stocks, NIFTY_WATCH), covers(jurik, STOCK_WATCH), covers(jurik, NIFTY_WATCH)]).toEqual([true, false, false, true]);
  });
  it('5 days up and a price above yesterday\'s high is LONG; the mirror is SHORT; equal is not a break', () => {
    expect(daysBefore(stockDays(104_000), stocks, DAY)).toMatchObject({ known: true, lean: 'LONG', high: 104_000 });
    expect(daysBefore(stockDays(104_000), stocks, DAY).movePct).toBeCloseTo(4, 5);
    expect([104_005, 104_000, 90_000].map((p) => breaks(stockDays(104_000), p))).toEqual(['LONG', 'NONE', 'NONE']);
    expect([95_995, 96_000, 110_000].map((p) => breaks(stockDays(96_000), p))).toEqual(['SHORT', 'NONE', 'NONE']);
  });
  it('a stock that did not move 3%, or has fewer than 5 whole days, gives nothing', () => {
    expect(breaks(stockDays(102_900), 110_000)).toBe('NONE');
    expect(breaks(stockDays(104_000).filter((c) => istDate(c.ts) !== dayBefore(5)), 110_000)).toBe('NONE');
  });
  it('never reads a candle of today', () => {
    const days = stockDays(104_000);
    const today = candle(fromIst(DAY, '09:15'), 200_000, 300_000);
    expect(daysBefore([...days, today], stocks, DAY)).toEqual(daysBefore(days, stocks, DAY));
  });
  it('Today says what it waits for, and afterwards what happened', () => {
    const days = stockDays(104_000);
    const first = (close: number) => candle(fromIst(DAY, '09:15'), 103_900, close);
    expect(dayBreakWaiting(days, stocks, DAY)).toBe('+4.0% in 5 days, buys above ₹1,040.00 between 09:15 and 09:30');
    expect(dayBreakWaiting([...days, first(104_100)], stocks, DAY)).toContain('was above ₹1,040.00 before 09:30');
    expect(dayBreakWaiting([...days, first(103_950)], stocks, DAY)).toContain('so no trade today');
    expect(dayBreakWaiting(stockDays(101_000), stocks, DAY)).toContain('too little');
    expect(dayBreakWaiting(days, stocks, DAY, true), 'traded before the first candle closed').toContain('its one signal of today has come');
    expect(dayBreakWaiting([...days, first(104_100)], stocks, DAY, false)).toContain('was above ₹1,040.00 before 09:30, but no trade was made');
    expect(dayBreakWaiting([], stocks, DAY)).toContain('5 whole days');
  });
  it('a file with a wrong value gives no strategy', () => {
    expect(checkNamedRules(stocks)).toEqual(stocks);
    expect(checkNamedRules(jurik)).toEqual(jurik);
    for (const bad of [{ stop_pct: 0 }, { target_pct: '1' }, { momentum_days: 1.5 }, { entry_from: '09:00' }, { entry_to: '09:45' }, { kind: 'other' }]) expect(checkNamedRules({ ...stocks, ...bad }), JSON.stringify(bad)).toBeNull();
    for (const bad of [{ macd: [26, 12, 9] }, { macd: [12, 26] }, { indices: ['GOLD'] }, { length: 1 }, { warmup_days: 3 }, { entry_from: '09:15' }]) expect(checkNamedRules({ ...jurik, ...bad }), JSON.stringify(bad)).toBeNull();
  });
});

describe('Shraddha 3: the trade (D109)', () => {
  const id = STOCK_WATCH.instrument.id;
  const at = (hhmm = '09:15') => paperRig({ at: hhmm, sets: [own(stocks)], limits });
  /** The price stands at `price` and the app looks once a second. */
  async function look(r: ReturnType<typeof paperRig>, days: Candle[], price: number, seconds = 4, spread = 5) {
    for (let n = 0; n < seconds; n += 1) {
      await r.tick(id, price, spread);
      r.engine.onOpening(STOCK_WATCH, days);
      await r.engine.idle();
      await r.wait(900);
    }
    expect(r.errors).toEqual([]);
    return r.db.positions('PAPER');
  }
  it('buys at once at 9:15, with the stop-loss 0.5% under and the target 1% above the fill', async () => {
    const r = at();
    const [p] = await look(r, stockDays(104_000), 104_300);
    expect(p).toMatchObject({ state: 'OPEN', side: 'BUY', named: true, rules: namedText(stocks), stopPct: 0.5, targetPct: 1 });
    expect(istTime(p!.createdAt)).toBe('09:15');
    expect(p!.createdAt - fromIst(DAY, '09:15')).toBeLessThan(1000);
    expect(p!.stopPaise).toBeCloseTo(p!.entryPaise * 0.995, -1);
    expect(p!.targetPaise!).toBeCloseTo(p!.entryPaise * 1.01, -1);
    for (let n = 0; n < 4; n += 1) {
      await r.tick(id, p!.targetPaise!, 5);
      await r.wait(1500);
    }
    expect(r.db.positions('PAPER')).toMatchObject([{ state: 'CLOSED', exitReason: 'TARGET' }]);
    expect(await look(r, stockDays(104_000), 104_300), 'one signal a day').toHaveLength(1);
  });
  it('sells short in the mirror, and closes at the stop-loss', async () => {
    const r = at();
    const [p] = await look(r, stockDays(96_000), 95_700);
    expect(p).toMatchObject({ state: 'OPEN', side: 'SELL', direction: 'SHORT' });
    expect(p!.stopPaise).toBeCloseTo(p!.entryPaise * 1.005, -1);
    for (let n = 0; n < 4; n += 1) {
      await r.tick(id, p!.stopPaise + 5, 5);
      await r.wait(1500);
    }
    expect(r.db.positions('PAPER')).toMatchObject([{ state: 'CLOSED', exitReason: 'STOP' }]);
  });
  it('waits while the price is inside yesterday\'s range, enters when it passes, and never after 9:30', async () => {
    const r = at('09:20');
    expect(await look(r, stockDays(104_000), 103_900)).toEqual([]);
    expect(await look(r, stockDays(104_000), 104_100)).toHaveLength(1);
    expect(await look(at('09:31'), stockDays(104_000), 104_300)).toEqual([]);
    expect(await look(at('09:14'), stockDays(104_000), 104_300, 2)).toEqual([]);
  });
  it('a price from before the open, or an old one, is not used', async () => {
    const r = at('09:14');
    await r.tick(id, 104_300, 5);
    r.setTime('09:15');
    r.engine.onOpening(STOCK_WATCH, stockDays(104_000));
    await r.engine.idle();
    expect([r.db.positions('PAPER'), r.db.journal({ mode: 'PAPER' })]).toEqual([[], []]);
  });
  it('waits for bid and ask to come together, and says why when they do not by 9:30', async () => {
    const r = at();
    expect(await look(r, stockDays(104_000), 104_300, 3, 500)).toEqual([]);
    expect(r.db.journal({ mode: 'PAPER' })).toEqual([]);
    expect(await look(r, stockDays(104_000), 104_300)).toHaveLength(1);
    const late = at();
    late.setTime('09:29');
    await late.wait(56_000);
    expect(await look(late, stockDays(104_000), 104_300, 2, 500)).toEqual([]);
    expect(late.db.journal({ mode: 'PAPER' })).toMatchObject([{ kind: 'SKIPPED', code: 'G6' }]);
  });
  it('D116: Activity says why a stock past its level at the open was not traded, once a day, and never trades on it', async () => {
    const said = (r: ReturnType<typeof paperRig>) => r.db.events('PAPER', 100).map((e) => e.text);
    const end = async (r: ReturnType<typeof paperRig>, day: Candle[], high: number) => {
      r.setTime('09:30');
      const all = [...day, candle(fromIst(DAY, '09:15'), 103_900, high)];
      for (let n = 0; n < 2; n += 1) await r.engine.onCandles(STOCK_WATCH, all.slice(-1), all);
    };
    const days = stockDays(104_000);
    const wide = at();
    await look(wide, days, 104_300, 3, 500);
    expect(said(wide).filter((t) => t.includes('It waits for them to come closer'))).toHaveLength(1);
    await look(wide, days, 103_900, 2);
    await end(wide, days, 104_300);
    expect(said(wide).filter((t) => /was above yesterday's high of ₹1,040\.00 between 09:15 and 09:30, but Shraddha 3 Stocks made no trade: at 09:15 bid .* and ask .* were more than 0\.1% apart/.test(t))).toHaveLength(1);
    const unseen = at();
    await look(unseen, days, 103_900, 2);
    await end(unseen, days, 104_300);
    expect(said(unseen).filter((t) => t.includes('made no trade: the app saw no fresh live price past it'))).toHaveLength(1);
    const inside = at();
    await end(inside, days, 103_950);
    const traded = at();
    expect(await look(traded, days, 104_300)).toHaveLength(1);
    await end(traded, days, 104_300);
    expect([...said(inside), ...said(traded)].filter((t) => t.includes('made no trade'))).toEqual([]);
    expect([wide, unseen, inside].map((r) => r.db.positions('PAPER').length)).toEqual([0, 0, 0]);
  });
  it('a split-up overnight is not taken for a break', async () => {
    const r = at();
    expect(await look(r, stockDays(96_000), 48_000)).toEqual([]);
    expect(r.db.journal({ mode: 'PAPER' })).toMatchObject([{ kind: 'SKIPPED', code: 'JUMP' }]);
  });
  it('the past run takes the same trade as PAPER: same entry, quantity, stop-loss, target, exit and charges', async () => {
    const days = stockDays(104_000);
    const prices = [103_900, 104_100, 104_400, 104_800, 105_300, 105_300];
    const r = at();
    for (const [n, price] of prices.entries()) {
      r.setTime(istTime(fromIst(DAY, '09:15') + n * MINUTE));
      await look(r, days, price, 4, 21);
    }
    const past = await playHistory({
      prices: {
        days: [DAY], known: [5, 4, 3, 2, 1, 0].map(dayBefore), watches: [STOCK_WATCH], options: () => [],
        minutes: () => prices.map((p, n) => candle(fromIst(DAY, '09:15') + n * MINUTE, p, p)),
        quarters: (_id, day) => days.filter((c) => istDate(c.ts) === day),
      },
      cfg: { ...engineCfg(limits), sets: [own(stocks)] }, halfSpreadPct: { stocks: 0.01, options: 0.2 },
    });
    const of = (p: Position) => [istTime(p.openedAt!), p.side, p.filledQty, istTime(p.closedAt!), p.exitReason];
    const [live] = r.db.positions('PAPER');
    expect(past.errors).toEqual([]);
    expect(past.positions.map(of)).toEqual([of(live!)]);
    expect(of(live!)).toEqual(['09:16', 'BUY', live!.filledQty, '09:19', 'TARGET']);
    // The ask stands half a spread above the price in the past run, so a few paise differ, never more.
    for (const k of ['entryPaise', 'stopPaise', 'targetPaise', 'exitPaise'] as const) expect(Math.abs(past.positions[0]![k]! - live![k]!), k).toBeLessThanOrEqual(25);
  });
  it('D117: the past run also takes a break that begins inside a minute, as PAPER does, and the stop-loss of that minute counts only when it came after', async () => {
    const days = stockDays(104_000);
    const bar = (n: number, open: number, high: number, low: number, close: number): Candle => ({ ts: fromIst(DAY, '09:15') + n * MINUTE, open, high, low, close, volume: 1000 });
    const play = async (bars: Candle[], before = days) => {
      const past = await playHistory({
        prices: { days: [DAY], known: [5, 4, 3, 2, 1, 0].map(dayBefore), watches: [STOCK_WATCH], options: () => [], minutes: () => bars, quarters: (_id, day) => before.filter((c) => istDate(c.ts) === day) },
        cfg: { ...engineCfg(limits), sets: [own(stocks)] }, halfSpreadPct: { stocks: 0.01, options: 0.2 },
      });
      expect(past.errors).toEqual([]);
      return past.positions.map((p) => [p.side, istTime(p.openedAt!), p.entryPaise, p.exitReason, istTime(p.closedAt!)]);
    };
    const flat = (n: number, price: number) => bar(n, price, price, price, price);
    // As on 1 Jan 2027: every minute begins under the level, one of them goes past it.
    expect(await play([bar(0, 103_900, 103_950, 103_850, 103_900), bar(1, 103_900, 104_100, 103_800, 103_950), flat(2, 103_400)])).toEqual([['BUY', '09:16', 104_015, 'STOP', '09:17']]);
    expect(await play([bar(0, 103_900, 103_995, 103_850, 103_900), flat(1, 103_900)]), 'never past it').toEqual([]);
    const quiet = Array.from({ length: 15 }, (_, n) => flat(n, 103_900));
    expect(await play([...quiet, flat(15, 104_100), flat(16, 104_100)]), 'a live look at 9:30 comes a moment too late').toEqual([]);
    // The low of 1,030 may have come before the entry. The minute ends above the stop-loss, so the trade goes on.
    expect(await play([bar(0, 103_000, 104_100, 103_000, 104_050), flat(1, 105_300)])).toMatchObject([['BUY', '09:15', 104_015, 'TARGET', '09:16']]);
    expect(await play([bar(0, 103_900, 104_100, 103_000, 103_100), flat(1, 105_300)]), 'it ends past the stop-loss').toMatchObject([['BUY', '09:15', 104_015, 'STOP', '09:15']]);
    expect(await play([bar(0, 103_900, 105_300, 103_880, 105_200), flat(1, 105_200)]), 'the target lies beyond the entry').toMatchObject([['BUY', '09:15', 104_015, 'TARGET', '09:15']]);
    expect(await play([bar(0, 103_900, 105_300, 103_000, 105_200), flat(1, 105_200)]), 'both: the stop-loss counts').toMatchObject([['BUY', '09:15', 104_015, 'STOP', '09:15']]);
    expect(await play([bar(0, 96_100, 96_150, 95_900, 96_000), flat(1, 95_000)], stockDays(96_000)), 'the mirror').toMatchObject([['SELL', '09:15', expect.any(Number), 'TARGET', '09:16']]);
  });
});

describe('Shraddha 3: on the server with live prices (D109)', () => {
  const closers: (() => Promise<void>)[] = [];
  afterEach(async () => {
    for (const c of closers.splice(0)) await c();
  });
  it('reads the days before ahead of the open, and trades within seconds of 9:15', async () => {
    const p = await paperServer({ at: '09:10', watch: { indices: [], stocks: ['MADEUP'] } });
    closers.push(p.close);
    p.kite.state.candles.set(STOCK_TOKEN, stockDays(104_000));
    p.live.price = 103_900;
    await p.rt.switchMode('PAPER');
    await p.zerodhaLogin();
    await p.step();
    expect(JSON.stringify(p.rt.state().watching)).toContain('buys above ₹1,040.00 between 09:15 and 09:30');
    p.setTime('09:15');
    for (let n = 0; n < 6; n += 1) {
      p.live.price = 104_300;
      await new Promise((done) => setTimeout(done, 60));
      await p.step();
      p.advance(1000);
    }
    expect(p.db.positions('PAPER')).toMatchObject([{ underlying: 'MADEUP', side: 'BUY', named: true }]);
  }, 20_000);
  it('D116: says once that the days before could not be read, tries again, and trades when it works', async () => {
    const p = await paperServer({ at: '09:10', watch: { indices: [], stocks: ['MADEUP'] } });
    closers.push(p.close);
    p.kite.state.candles.set(STOCK_TOKEN, stockDays(104_000));
    p.kite.state.trouble = { status: 503, error_type: 'NetworkException' };
    p.live.price = 103_900;
    await p.rt.switchMode('PAPER');
    await p.zerodhaLogin();
    for (let n = 0; n < 3; n += 1) {
      await p.step();
      p.advance(31_000);
    }
    const said = () => p.db.events('PAPER', 100).map((e) => e.text).filter((t) => t.includes('MADEUP: the days before today could not be read'));
    expect(said()).toHaveLength(1);
    p.kite.state.trouble = null;
    await p.step();
    expect(JSON.stringify(p.rt.state().watching)).toContain('buys above ₹1,040.00');
    expect(said()).toHaveLength(1);
  }, 20_000);
});

describe('the numbers', () => {
  it('D107: the profit factor is what was won for each rupee lost', () => {
    expect(profitFactor([300, -100, -100, 0])).toBe(1.5);
    expect([profitFactor([]), profitFactor([5, 0])]).toEqual([null, null]);
    expect(profitFactor([-5])).toBe(0);
    expect(summarise([{ closedAt: 1, day: DAY, net: 300, gross: 300, charges: 0 }, { closedAt: 2, day: DAY, net: -200, gross: -200, charges: 0 }]).profitFactor).toBe(1.5);
  });
  it('D110: the months of a named strategy add up to its year', () => {
    for (const { past } of files) {
      const [all] = past!.of;
      const m = past!.months!;
      const sum = (f: (x: (typeof m)[number]) => number) => m.reduce((n, x) => n + f(x), 0);
      expect(m.map((x) => x.month)).toEqual([...Array(12).keys()].map((n) => `2026-${String(n + 1).padStart(2, '0')}`));
      expect([sum((x) => x.trades), sum((x) => x.won)]).toEqual([all!.trades, all!.won]);
      expect(Math.abs(sum((x) => x.net_rupees) - all!.net_rupees)).toBeLessThanOrEqual(6);
      const { average_win: w, average_loss: l, at_target, at_stop, other_end } = past!.more!;
      expect(at_target + at_stop + other_end).toBe(all!.trades);
      expect(Math.abs(w * all!.won + l * (all!.trades - all!.won) - all!.net_rupees)).toBeLessThanOrEqual(all!.trades);
      expect(past!.points!.length).toBeGreaterThan(2);
    }
  });
  it('D115: five years, each from its own twelve months, and 2026 is the one-year run', () => {
    for (const { past } of files) {
      const { all, years, months, points } = past!.five!;
      const total = (list: { trades: number; won: number; net_rupees: number }[]) => list.reduce((n, x) => [n[0]! + x.trades, n[1]! + x.won, n[2]! + x.net_rupees], [0, 0, 0]);
      expect(years.map((y) => y.year)).toEqual(['2022', '2023', '2024', '2025', '2026']);
      expect(months).toHaveLength(60);
      for (const y of years) {
        const own = months.filter((m) => m.month.startsWith(y.year));
        expect(own.map((m) => m.month.slice(5))).toEqual([...Array(12).keys()].map((n) => String(n + 1).padStart(2, '0')));
        const [trades, won, net] = total(own);
        expect([trades, won]).toEqual([y.trades, y.won]);
        expect(Math.abs(net! - y.net_rupees)).toBeLessThanOrEqual(6);
        expect(Math.abs(y.net_rupees / y.trades - y.average_rupees)).toBeLessThanOrEqual(1);
      }
      const [trades, won, net] = total(years);
      expect([trades, won]).toEqual([all.trades, all.won]);
      expect(Math.abs(net! - all.net_rupees)).toBeLessThanOrEqual(3);
      expect(years.at(-1)).toMatchObject({ trades: past!.of[0]!.trades, won: past!.of[0]!.won, net_rupees: past!.of[0]!.net_rupees, days: past!.days });
      expect(months.slice(-12)).toEqual(past!.months);
      expect(points.length).toBeGreaterThan(2);
    }
  });
  it('every strategy has its own past figures, and they add up', () => {
    const past = [...files.map((f) => f.past), ...Object.values(loadPastValues())];
    expect(past).toHaveLength(5);
    for (const p of past) {
      const [all, ...parts] = p!.of;
      expect(parts.reduce((n, x) => n + x.trades, 0)).toBe(all!.trades);
      expect(parts.reduce((n, x) => n + x.won, 0)).toBe(all!.won);
      expect(Math.abs(parts.reduce((n, x) => n + x.net_rupees, 0) - all!.net_rupees)).toBeLessThanOrEqual(2);
      for (const x of p!.of) {
        expect(Math.abs(x.net_rupees / x.trades - x.average_rupees)).toBeLessThanOrEqual(1);
        expect(x.profit_factor! > 1).toBe(x.net_rupees > 0);
      }
    }
    for (const f of files) expect(f.about.length).toBeGreaterThan(2);
  });
  it('REPLAY plays the same with all of them on', async () => {
    const [plain, on] = [replayRig(), replayRig({ sets: [{ name: 'default', quiet: true, signal, limits }, own(jurik), own(stocks)] })];
    await plain.playAll();
    await on.playAll();
    const of = (r: ReturnType<typeof replayRig>) => r.db.positions('REPLAY').map(({ id: _id, ...p }) => p);
    expect(of(on)).toEqual(of(plain));
  });
});

describe('volumes from Kite', () => {
  const closers: (() => Promise<void>)[] = [];
  afterEach(async () => {
    for (const c of closers.splice(0)) await c();
  });
  it('are read as numbers; one that is missing or wrong is left out', async () => {
    const k = await mockKite();
    closers.push(k.close);
    k.state.volume = (id) => (id === 'NSE:MADEUP' ? 1234 : 'many');
    const api = new KiteApi(new KiteHttp({ root: k.env.KITE_API_ROOT, apiKey: k.apiKey, now: Date.now, steady: () => performance.now() }));
    const { accessToken } = await api.login(k.newRequestToken(), k.apiSecret);
    expect([...await api.volumes(['NSE:MADEUP', 'NSE:MADEUP2', 'NSE:NOTHERE'], accessToken)]).toEqual([['NSE:MADEUP', 1234]]);
  });
});
