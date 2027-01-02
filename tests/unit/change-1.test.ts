// Change request 1, the parts that are pure functions: O11, O12, O13 and O14 against answer_key_2.json. All numbers are made-up.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { ChargesFile } from '../../core/costs.ts';
import { runGates, type GateInput } from '../../core/gates.ts';
import { howSure, howSureText, phi } from '../../core/how-sure.ts';
import { limitsInRupees, limitsText } from '../../core/limits-in-rupees.ts';
import { toPaise } from '../../core/money.ts';
import { inPause, leavesVwap, markFor, markWords } from '../../core/paper-tests.ts';
import { splits } from '../../core/results.ts';
import { candleClose, fromIst, MINUTE } from '../../core/time.ts';
import type { Direction, Limits, Mode, TradeKind } from '../../core/types.ts';
import { emptyRates, strategy } from '../fixtures/load.ts';

interface Kind { limited_by: string; risk_paise: number; value_paise: number; charges_win_paise: number; charges_loss_paise: number; break_even_pct: number; break_even_shown: number }
const key = JSON.parse(readFileSync('sample-data/answer_key_2.json', 'utf8')) as {
  rates: ChargesFile;
  limits_cases: {
    name: string;
    in: Limits & { max_same_way_index_trades: number; indices_watched: number; stocks_watched: number };
    expected: { options: Kind; stocks: Kind; options_at_once: number; stocks_at_once: number; worst_at_once_paise: number; daily_limit_paise: number; worst_above_daily_limit: boolean };
  }[];
  phi_checks: [number, number][];
  confidence_cases: { name: string; nets_paise: number[]; expected: { n: number; mean_paise: number; chance: number; trades_needed: number | null } | null }[];
  pause_cases: { pause_from: string; pause_to: string; cases: { candle_start: string; paused: boolean }[] };
  vwap_exit_cases: { kind: TradeKind; test: string | null; direction: Direction; close: number; vwap: number | null; exit: boolean }[];
  circuit_cases: { room_pct: number; upper: number; lower: number; cases: { mode: Mode; kind: TradeKind; direction: Direction; ask?: number; bid?: number; upper?: number | null; pass: boolean }[] };
};
type Case = (typeof key.limits_cases)[number];
const worked = (c: Case, over: Partial<Limits> = {}, rates = key.rates) => limitsInRupees({ ...c.in, ...over }, { indices: c.in.indices_watched, stocks: c.in.stocks_watched }, c.in.max_same_way_index_trades, rates);
const [A, B, C, , E] = key.limits_cases as [Case, Case, Case, Case, Case];

describe('O11 limits in rupees', () => {
  it.each(key.limits_cases)('$name', (c) => {
    const r = worked(c);
    const e = c.expected;
    for (const kind of ['options', 'stocks'] as const) {
      expect(r[kind]).toMatchObject({ limitedBy: e[kind].limited_by, risk: e[kind].risk_paise, value: e[kind].value_paise, breakEven: { chargesWin: e[kind].charges_win_paise, chargesLoss: e[kind].charges_loss_paise } });
      expect(Math.abs(r[kind].breakEven!.pct! - e[kind].break_even_pct)).toBeLessThanOrEqual(0.01);
      expect(Math.round(r[kind].breakEven!.pct!)).toBe(e[kind].break_even_shown);
    }
    expect(r).toMatchObject({ optionsAtOnce: e.options_at_once, stocksAtOnce: e.stocks_at_once, worst: e.worst_at_once_paise, daily: e.daily_limit_paise, worstAboveDaily: e.worst_above_daily_limit });
  });
  it('the words of case A, exactly as in the spec', () => {
    expect(limitsText(worked(A))).toEqual({
      risk: 'With ₹2,00,000: an option trade risks up to ₹4,000 and a stock trade up to ₹375. The largest position of ₹50,000 holds a stock trade to that.',
      worst: 'If every trade that can be open at once hit its stop-loss together: about ₹9,500 (2 option trades, 4 stock trades). Everything closes when the day is down ₹16,000.',
      warning: null,
      breakEven: 'To cover losses and charges, about 34 in 100 option trades and 38 in 100 stock trades must reach the target, if every trade ends at its stop-loss or its target. Many end at 15:10 instead.',
      kept: 'After losses, new trades are sized on what is left. A price that jumps past the stop-loss can lose more. Whole lots and whole shares make a trade smaller, never larger.',
    });
  });
  it('the warning, one trade, no kind held by the cap, both held, an empty watchlist, and LIVE with its week and total', () => {
    expect(limitsText(worked(C)).warning).toBe('That is more than the daily loss limit, so one bad moment could pass it.');
    expect(limitsText(worked(B)).worst).toContain('about ₹4,000 (1 option trade).');
    expect(limitsText(worked(E)).risk).toBe('With ₹2,00,000: an option trade risks up to ₹4,000 and a stock trade up to ₹4,000.');
    expect(limitsText(worked(A, { risk_per_trade_pct: 50 })).risk).toContain('holds an option trade and a stock trade to that.');
    expect(limitsText(limitsInRupees(A.in, { indices: 0, stocks: 0 }, 1, key.rates)).worst).toMatch(/^The watchlist is empty, so no trade can be open\. Everything closes/);
    expect(limitsText(worked(A, { max_weekly_loss_pct: 10, max_total_loss_pct: 20 })).worst).toMatch(/Everything closes when the day is down ₹16,000, the week ₹20,000, or LIVE in all ₹40,000\.$/);
  });
  it('a target that cannot cover the charges is said, not given a share; missing charges give none at all', () => {
    const thin = worked(A, { target_pct_stocks: 0.05 });
    expect(thin.stocks.breakEven!.pct).toBeNull();
    expect(limitsText(thin).breakEven).toBe('To cover losses and charges, about 34 in 100 option trades must reach the target, if every trade ends at its stop-loss or its target. Many end at 15:10 instead. No share of winners covers the charges of stock trades: even at the target they lose money.');
    const unknown = worked(A, {}, emptyRates);
    expect([unknown.options.breakEven, unknown.stocks.breakEven]).toEqual([null, null]);
    expect(limitsText(unknown).breakEven).toContain('is not known');
  });
  it('stocks go first when they risk more, and options get the places that are left', () => {
    // 6 places, 5 stocks at ₹4,000 each and options held to less.
    const r = limitsInRupees({ ...A.in, stop_loss_pct_stocks: 10, stop_loss_pct_options: 5 }, { indices: 3, stocks: 5 }, 1, key.rates);
    expect(r.stocks.risk).toBeGreaterThan(r.options.risk);
    expect([r.stocksAtOnce, r.optionsAtOnce]).toEqual([5, 1]);
  });
});

describe('O12 how sure', () => {
  it.each(key.phi_checks)('the normal distribution at %d', (x, want) => expect(Math.abs(phi(x) - want)).toBeLessThanOrEqual(0.0005));
  it.each(key.confidence_cases)('$name', ({ nets_paise, expected }) => {
    const h = howSure(nets_paise);
    if (!expected) return expect(h).toBeNull();
    expect(h).toMatchObject({ n: expected.n, tradesNeeded: expected.trades_needed });
    expect(Math.abs(h!.mean - expected.mean_paise)).toBeLessThanOrEqual(0.01);
    expect(Math.abs(h!.chance - expected.chance)).toBeLessThanOrEqual(0.0005);
  });
  it('the words: below 95%, at 95% or more, not above zero, and too few', () => {
    const [k1, , k3, k4] = key.confidence_cases.map((c) => howSure(c.nets_paise)) as [ReturnType<typeof howSure>, unknown, ReturnType<typeof howSure>, ReturnType<typeof howSure>];
    expect(howSureText(k1)).toBe('The chance that the true average is above zero is about 76%. Below 95% it can be luck. At this rate it would take about 63 trades to tell.');
    expect(howSureText(k3)).toBe('The average is not above zero.');
    expect(howSureText(k4)).toBe('Too few trades to say whether this is more than luck.');
    expect(howSureText(howSure([]))).toBe('Too few trades to say whether this is more than luck.');
    const at = (chance: number) => howSureText({ n: 100, mean: 1, chance, tradesNeeded: 101 });
    // 94.9% must not be shown as 95% and then called luck.
    expect(at(0.949)).toContain('about 94%. Below 95% it can be luck.');
    expect(at(0.95)).toBe('The chance that the true average is above zero is about 95%.');
    expect(at(0.9999)).toBe('The chance that the true average is above zero is more than 99%.');
  });
});

describe('O13 PAPER tests, the rules', () => {
  const pause = { pause_on: true, pause_from: key.pause_cases.pause_from, pause_to: key.pause_cases.pause_to, vwap_exit_on: false };
  it.each(key.pause_cases.cases)('T1: the candle of $candle_start', ({ candle_start, paused }) => {
    const close = candleClose(fromIst('2026-12-22', candle_start));
    expect(inPause(pause, close)).toBe(paused);
    expect(inPause({ ...pause, pause_on: false }, close)).toBe(false);
  });
  it.each(key.vwap_exit_cases)('T2: $kind $direction, mark $test, close $close, VWAP $vwap', (c) => {
    expect(leavesVwap({ kind: c.kind, test: c.test ?? undefined, direction: c.direction }, c.close, c.vwap)).toBe(c.exit);
  });
  it('the marks: every trade under T1, only stock trades under T2, none with both off', () => {
    const vwap = { ...pause, pause_on: false, vwap_exit_on: true };
    expect([markFor(pause, 'OPTION'), markFor(pause, 'STOCK'), markFor(vwap, 'OPTION'), markFor(vwap, 'STOCK')]).toEqual(['pause 11:30-13:00', 'pause 11:30-13:00', undefined, 'vwap-exit']);
    expect([markFor(strategy.paper_tests, 'STOCK'), markFor(undefined, 'STOCK')]).toEqual([undefined, undefined]);
    expect(['pause 11:30-13:00', 'vwap-exit', 'No test'].map(markWords)).toEqual(['Midday pause, 11:30 to 13:00', 'VWAP exit, stocks', 'No test']);
  });
  it('both ship switched off with empty times', () => {
    expect(strategy.paper_tests).toEqual({ pause_on: false, pause_from: '', pause_to: '', vwap_exit_on: false });
  });
  it('Results: the split by test exists only once a marked trade does', () => {
    const t = (net: number, test?: string) => ({ closedAt: 1, day: 'd', net, gross: net, charges: 0, underlying: 'X', kind: 'STOCK' as const, reason: 'STOP', test });
    expect(splits([t(1), t(2)])).not.toHaveProperty('test');
    expect(splits([t(1), t(-2, 'vwap-exit')]).test).toEqual([{ name: 'vwap-exit', trades: 1, wins: 0, net: -2 }, { name: 'No test', trades: 1, wins: 1, net: 1 }]);
  });
});

describe('O14 G11 room before the circuit limit', () => {
  const now = fromIst('2026-12-23', '10:00');
  const k = key.circuit_cases;
  /** Everything else passes, so G11 alone decides. */
  const run = (o: Partial<GateInput>, price = 100_000) =>
    runGates(
      {
        mode: 'PAPER', now, kind: 'STOCK', direction: 'SHORT', killOn: false, sessionValid: true, dayStatus: { kind: 'TRADING' }, dayPnl: 0, capitalPaise: 20_000_000, maxDailyLossPct: 4, dayLossBreached: false, longLoss: null,
        tradesToday: 0, maxTradesPerDay: 4, openPositions: 0, maxOpenPositions: 2, busyOnUnderlying: false, sameWayIndices: [], lastExitOnUnderlying: null, quote: { bid: price, ask: price, ltp: price, ts: now },
        qty: 10, targetProfit: 15_000, estimatedCharges: 5_000, signalCloseTs: now, entryFrom: '09:45', entryTo: '14:45', squareOff: '15:10', marginAvailable: 1e9, orderValue: 1, name: 'MADEUP',
        circuit: { upper: toPaise(k.upper), lower: toPaise(k.lower), ts: now }, ...o,
      },
      { ...strategy.gates, min_circuit_room_pct: k.room_pct },
    );
  it.each(k.cases)('$mode $kind $direction ask $ask bid $bid upper $upper', (c) => {
    const circuit = c.upper === null ? null : { upper: toPaise(k.upper), lower: toPaise(k.lower), ts: now };
    const r = run({ mode: c.mode, kind: c.kind, direction: c.direction, circuit }, toPaise((c.ask ?? c.bid)!));
    expect(r.results.find((x) => x.id === 'G11')).toMatchObject({ pass: c.pass });
  });
  it('ships with a room of 2%', () => expect(strategy.gates.min_circuit_room_pct).toBe(2));
  it('the reason says the price, the limit and the room; an unknown limit is said', () => {
    expect(run({}, 107_800).failed!.detail).toBe('the price of ₹1,078.00 is 2% or less from the upper circuit limit of ₹1,100.00');
    expect(run({ direction: 'LONG' }, 91_800).failed!.detail).toBe('the price of ₹918.00 is 2% or less from the lower circuit limit of ₹900.00');
    expect(run({ circuit: null }).failed!.detail).toBe('the circuit limits of MADEUP are not known');
    for (const bad of [{ upper: 0, lower: 90_000 }, { upper: 110_000, lower: 0 }]) expect(run({ circuit: { ...bad, ts: now } }).failed?.id).toBe('G11');
  });
  it('limits of 15 minutes ago still count, older ones do not', () => {
    const at = (age: number) => run({ circuit: { upper: 110_000, lower: 90_000, ts: now - age } }).failed?.id ?? null;
    expect([at(15 * MINUTE), at(15 * MINUTE + 1)]).toEqual([null, 'G11']);
  });
  it('options and REPLAY are not checked, and say so', () => {
    for (const o of [{ kind: 'OPTION' }, { mode: 'REPLAY' }] as const) expect(run({ ...o, circuit: null }).results.find((x) => x.id === 'G11')).toMatchObject({ pass: true, detail: expect.stringContaining('not checked') });
  });
});
