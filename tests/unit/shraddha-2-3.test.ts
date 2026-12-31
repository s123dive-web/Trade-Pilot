// O17: the owner's strategies "Shraddha 2 Jurik" (D105) and "Shraddha 3 Stocks" (D106). All prices are made-up.
import { afterEach, describe, expect, it } from 'vitest';
import { insurers, pickInsured } from '../../core/contracts.ts';
import { dayBreak, dayBreakWaiting, type DayBreakRules } from '../../core/day-break.ts';
import { hourCandles, jurikCheck, jurikRows, type JurikRules } from '../../core/jurik.ts';
import { checkNamedRules, covers, namedText } from '../../core/named.ts';
import { profitFactor, summarise } from '../../core/results.ts';
import { DAY as DAY_MS, fromIst, istDate, istTime, MINUTE } from '../../core/time.ts';
import type { Candle, Instrument } from '../../core/types.ts';
import { KiteApi } from '../../brokers/kite/api.ts';
import { KiteHttp } from '../../brokers/kite/http.ts';
import type { RuleSet } from '../../engine/types.ts';
import { loadNamed, loadPastValues } from '../../server/config.ts';
import { engineCfg, NIFTY, NIFTY_WATCH, paperRig, replayRig, STOCK_WATCH } from '../fixtures/harness.ts';
import { mockKite } from '../fixtures/mock-kite.ts';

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
  it('is what the owner told: length 9, phase 0.15, MACD 12 26 9, NIFTY and BANKNIFTY', () => {
    expect(jurik).toMatchObject({ kind: 'jurik', name: 'Shraddha 2 Jurik', indices: ['NIFTY', 'BANKNIFTY'], length: 9, phase: 0.15, macd: [12, 26, 9] });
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
  async function rig(price = 20_000) {
    const r = paperRig({ at: istTime(candles.at(-1)!.ts + 15 * MINUTE + 5000), sets: [own(jurik)], limits });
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
  it('buys the call at the busiest strike, with no target and the stop-loss at the line', async () => {
    const r = await rig();
    expect(r.errors).toEqual([]);
    expect(r.db.positions('PAPER')).toHaveLength(1);
    expect(r.trade()).toMatchObject({ state: 'OPEN', side: 'BUY', direction: 'LONG', instrument: { symbol: call.symbol }, targetPaise: null, byIndex: { stop: line, target: null }, rules: namedText(jurik) });
    expect(r.trade().profitCheck).toBeUndefined();
    const orders = (await r.broker.orders()).filter((o) => o.type === 'SL');
    expect(orders).toMatchObject([{ side: 'SELL', status: 'TRIGGER_PENDING' }]);
    expect(orders[0]!.triggerPaise).toBeGreaterThan(0);
    expect(r.trade().filledQty * (r.trade().entryPaise - r.trade().stopPaise)).toBeLessThanOrEqual(limits.capital_rupees * limits.risk_per_trade_pct);
  });
  it('a cheap option still gets a stop-loss order above zero', async () => {
    const r = await rig(2500);
    expect(spot - line).toBeGreaterThan(2500);
    expect(r.db.journal({ mode: 'PAPER' }).filter((j) => j.kind === 'SKIPPED').map((j) => j.reason)).toEqual([]);
    expect(r.trade()).toMatchObject({ state: 'OPEN', stopPaise: 250 });
  });
  it('one paisa above the line does nothing, touching it closes the trade', async () => {
    const r = await rig();
    await r.prices(line + 1, 19_000);
    expect(r.trade().state).toBe('OPEN');
    for (let n = 0; n < 4; n += 1) await r.prices(line, 19_000);
    expect(r.trade()).toMatchObject({ state: 'CLOSED', exitReason: 'STOP' });
    expect((await r.broker.orders()).filter((o) => ['OPEN', 'TRIGGER_PENDING'].includes(o.status))).toEqual([]);
  });
  it('the stop-loss follows the line every hour, and stays where it is inside the hour', async () => {
    const r = await rig();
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
  it('G5: a second index in the same direction is skipped', async () => {
    const r = await rig();
    const bank = { ...NIFTY, id: 'NSE:NIFTY BANK', token: 260105, symbol: 'NIFTY BANK', underlying: 'BANKNIFTY' };
    r.market.chain = r.market.chain.map((i) => ({ ...i, id: `B${i.id}`, underlying: 'BANKNIFTY' }));
    (r.market as unknown as { volumes: unknown }).volumes = async () => new Map([[`B${put.id}`, 500]]);
    await r.tick(bank.id, spot);
    for (const i of r.market.chain) await r.tick(i.id, 20_000, 5);
    await r.engine.onCandles({ underlying: 'BANKNIFTY', kind: 'INDEX', instrument: bank }, candles.slice(-N), candles);
    expect(r.db.positions('PAPER')).toHaveLength(1);
    expect(r.db.journal({ mode: 'PAPER' }).filter((j) => j.kind === 'SKIPPED')).toMatchObject([{ code: 'G5' }]);
  });
  it('closes at 15:10 and never stays overnight', async () => {
    const r = await rig();
    r.setTime('15:10');
    for (let n = 0; n < 4; n += 1) await r.prices(spot, 21_000);
    expect(r.trade()).toMatchObject({ state: 'CLOSED', exitReason: 'TIME' });
  });
});

/** Five days that go from 100,000 paise to `to`, yesterday between low and high, then the closes of today. */
function stockDays(to: number, closes: number[], from = 100_000, wick = 100): Candle[] {
  const out: Candle[] = [];
  for (let n = 5; n >= 1; n -= 1) for (let i = 0; i < 25; i += 1) {
    const at = (k: number) => Math.round(from + ((to - from) * Math.min(k, 100)) / 100);
    const k = (5 - n) * 25 + i;
    out.push(candle(fromIst(dayBefore(n), '09:15') + i * 15 * MINUTE, at(k), at(k + 1), 0));
  }
  closes.forEach((close, i) => out.push(candle(fromIst(DAY, '09:15') + i * 15 * MINUTE, i === 0 ? to : closes[i - 1]!, close, wick)));
  return out;
}

describe('Shraddha 3: the rule', () => {
  it('stocks only, 1% at most, target twice as far', () => {
    expect(stocks).toMatchObject({ momentum_days: 5, max_stop_pct: 1, reward: 2, stop_at: 'today' });
    expect([covers(stocks, STOCK_WATCH), covers(stocks, NIFTY_WATCH), covers(jurik, STOCK_WATCH), covers(jurik, NIFTY_WATCH)]).toEqual([true, false, false, true]);
  });
  it('5 days up and a close above yesterday\'s high is LONG; the mirror is SHORT', () => {
    const up = dayBreak(stockDays(104_000, [104_000, 104_300]), stocks);
    expect(up).toMatchObject({ lean: 'LONG', high: 104_000, signal: 'LONG', stops: { low: 103_900, high: 104_400 } });
    expect(up.movePct).toBeCloseTo(4, 5);
    expect(dayBreak(stockDays(96_000, [96_000, 95_700]), stocks)).toMatchObject({ lean: 'SHORT', signal: 'SHORT' });
  });
  it('a stock that did not move 3%, or breaks the other way, or only touches, gives nothing', () => {
    expect(dayBreak(stockDays(102_900, [102_900, 104_000]), stocks)).toMatchObject({ lean: null, signal: 'NONE' });
    expect(dayBreak(stockDays(104_000, [104_000, 102_000]), stocks).signal).toBe('NONE');
    expect(dayBreak(stockDays(104_000, [104_000, 104_000]), stocks).signal).toBe('NONE');
  });
  it('one signal a day, none with a hole or with fewer than 5 days', () => {
    expect(dayBreak(stockDays(104_000, [104_000, 104_300, 104_600]), stocks).signal).toBe('NONE');
    const hole = stockDays(104_000, [104_000, 104_000, 104_300]).toSpliced(-2, 1);
    expect(dayBreakWaiting(dayBreak(hole, stocks), stocks)).toContain('missing');
    expect(dayBreak(stockDays(104_000, [104_000, 104_300]).filter((c) => istDate(c.ts) !== dayBefore(5)), stocks)).toMatchObject({ why: 'days', signal: 'NONE' });
  });
  it('a file with a wrong value gives no strategy', () => {
    expect(checkNamedRules(stocks)).toEqual(stocks);
    expect(checkNamedRules(jurik)).toEqual(jurik);
    for (const bad of [{ max_stop_pct: 0 }, { reward: '2' }, { stop_at: 'x' }, { momentum_days: 1.5 }, { entry_from: '09:00' }, { kind: 'other' }]) expect(checkNamedRules({ ...stocks, ...bad }), JSON.stringify(bad)).toBeNull();
    for (const bad of [{ macd: [26, 12, 9] }, { macd: [12, 26] }, { indices: ['GOLD'] }, { length: 1 }, { warmup_days: 3 }]) expect(checkNamedRules({ ...jurik, ...bad }), JSON.stringify(bad)).toBeNull();
  });
});

describe('Shraddha 3: the trade', () => {
  const id = STOCK_WATCH.instrument.id;
  async function rig(candles: Candle[], price: number) {
    const r = paperRig({ at: istTime(candles.at(-1)!.ts + 15 * MINUTE + 5000), sets: [own(stocks)], limits });
    await r.tick(id, price, 5);
    await r.engine.onCandles(STOCK_WATCH, candles.slice(-2), candles);
    for (let n = 0; n < 4; n += 1) {
      await r.tick(id, price, 5);
      await r.wait(1500);
    }
    return r;
  }
  it('buys with the stop-loss at the low of the day and the target twice as far', async () => {
    const r = await rig(stockDays(104_000, [104_000, 104_300]), 104_300);
    expect(r.errors).toEqual([]);
    const [p] = r.db.positions('PAPER');
    expect(p).toMatchObject({ state: 'OPEN', side: 'BUY', stopPaise: 103_900, byPrice: { stop: 103_900, reward: 2 }, rules: namedText(stocks) });
    expect(p!.targetPaise! - p!.entryPaise).toBe(2 * (p!.entryPaise - 103_900));
    for (let n = 0; n < 4; n += 1) {
      await r.tick(id, p!.targetPaise!, 5);
      await r.wait(1500);
    }
    expect(r.db.positions('PAPER')[0]).toMatchObject({ state: 'CLOSED', exitReason: 'TARGET' });
  });
  it('sells with the stop-loss at the high of the day', async () => {
    const [p] = (await rig(stockDays(96_000, [96_000, 95_700]), 95_700)).db.positions('PAPER');
    expect(p).toMatchObject({ state: 'OPEN', side: 'SELL', direction: 'SHORT', stopPaise: 96_100 });
  });
  it('no trade when the stop-loss is more than 1% away', async () => {
    const r = await rig(stockDays(104_000, [104_000, 104_300], 100_000, 900), 104_300);
    expect(r.db.positions('PAPER')).toEqual([]);
    expect(r.db.journal({ mode: 'PAPER' }).filter((j) => j.kind === 'SKIPPED')).toMatchObject([{ code: 'STOP_FAR', reason: expect.stringContaining('1% is the most') }]);
  });
});

describe('the numbers', () => {
  it('D107: the profit factor is what was won for each rupee lost', () => {
    expect(profitFactor([300, -100, -100, 0])).toBe(1.5);
    expect([profitFactor([]), profitFactor([5, 0])]).toEqual([null, null]);
    expect(profitFactor([-5])).toBe(0);
    expect(summarise([{ closedAt: 1, day: DAY, net: 300, gross: 300, charges: 0 }, { closedAt: 2, day: DAY, net: -200, gross: -200, charges: 0 }]).profitFactor).toBe(1.5);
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
