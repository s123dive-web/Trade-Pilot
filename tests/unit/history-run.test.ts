// O16: past days through the PAPER engine. All prices are made-up. The sample candles give one LONG on 22 Dec (13:45) and SHORTs on 23 Dec.
import { describe, expect, it } from 'vitest';
import { fromIst, istTime, MINUTE } from '../../core/time.ts';
import type { Candle, Instrument } from '../../core/types.ts';
import { playHistory, type PastPrices } from '../../engine/history-run.ts';
import type { EngineConfig, Watch } from '../../engine/types.ts';
import { sampleCandles } from '../fixtures/load.ts';
import { engineCfg, STOCK } from '../fixtures/harness.ts';

const DAY = '2026-12-22';
const DAYS = ['2026-12-21', DAY, '2026-12-23'];
const quarters = sampleCandles();
const dayOf = (c: Candle) => DAYS.find((d) => c.ts >= fromIst(d, '09:15') && c.ts < fromIst(d, '15:30'));
/** Every minute stands still at the open of its candle, or at `flat`, unless a test sets it: [open, high, low, close]. */
const minutesOf = (day: string, x: number, set: Record<string, [number, number, number, number]> = {}, flat = 0): Candle[] =>
  quarters.filter((c) => dayOf(c) === day).flatMap((c) => Array.from({ length: 15 }, (_, n) => {
    const ts = c.ts + n * MINUTE;
    const p = flat || Math.round(c.open * x);
    const [open, high, low, close] = set[istTime(ts)] ?? [p, p, p, p];
    return { ts, open, high, low, close, volume: 1 };
  }));

const stock: Watch = { underlying: STOCK.underlying, kind: 'STOCK', instrument: STOCK };
const nifty: Watch = { underlying: 'NIFTY', kind: 'INDEX', instrument: { id: 'NSE:NIFTY 50', token: 1, symbol: 'NIFTY 50', exchange: 'NSE', kind: 'INDEX', underlying: 'NIFTY', lotSize: 1, tickPaise: 5 } };
const call: Instrument = { id: 'NFO:CE', token: 2, symbol: 'NIFTYCE', exchange: 'NFO', kind: 'OPTION', underlying: 'NIFTY', lotSize: 65, tickPaise: 5, expiry: '2026-12-29', strikePaise: 2_400_000, optionType: 'CE' };
const set = (o: Partial<PastPrices> = {}, bars: Record<string, [number, number, number, number]> = {}): PastPrices => ({
  days: [DAY], known: DAYS, watches: [stock],
  minutes: (_id, day) => minutesOf(day, 1, bars, 150_000),
  quarters: (_id, day) => quarters.filter((c) => dayOf(c) === day),
  options: () => [], ...o,
});
const { signal, limits } = engineCfg();
const cfg = (over: Partial<EngineConfig> = {}): EngineConfig => ({ ...engineCfg(), sets: [{ name: 'default', signal, limits }], ...over });
const play = (prices: PastPrices, c = cfg()) => playHistory({ prices, cfg: c, halfSpreadPct: { stocks: 0.02, options: 0.2 } });
const IN: [number, number, number, number] = [150_000, 150_000, 150_000, 150_000];

describe('O16: a past day through the PAPER engine', () => {
  it('opens one minute after the candle closed, at the ask, and closes at 15:10 at the bid', async () => {
    const r = await play(set({}, { '13:46': IN, '15:10': [150_200, 150_200, 150_200, 150_200] }));
    expect(r.errors).toEqual([]);
    expect(r.positions).toHaveLength(1);
    const p = r.positions[0]!;
    expect(istTime(p.openedAt!)).toBe('13:46');
    expect(p).toMatchObject({ direction: 'LONG', state: 'CLOSED', entryPaise: 150_030, exitReason: 'TIME', exitPaise: 150_170 });
    expect(istTime(p.closedAt!)).toBe('15:10');
    expect(p.gross).toBe(140 * p.filledQty);
    expect(p.net).toBe(p.gross! - p.charges!);
    expect(p.charges).toBeGreaterThan(0);
  });
  it('a minute that holds both the stop and the target counts as the stop', async () => {
    const r = await play(set({}, { '13:46': IN, '13:50': [150_000, 160_000, 140_000, 150_000] }));
    const p = r.positions[0]!;
    expect(p.exitReason).toBe('STOP');
    // The stop is 0.75% below 150030, and the sale gets the bid there.
    expect(p.stopPaise).toBe(148_905);
    expect(p.exitPaise).toBe(148_875);
    expect(istTime(p.closedAt!)).toBe('13:50');
  });
  it('the target is taken when only the target was reached', async () => {
    const r = await play(set({}, { '13:46': IN, '13:50': [150_000, 153_000, 149_900, 150_000] }));
    expect(r.positions[0]).toMatchObject({ exitReason: 'TARGET', targetPaise: 152_280, exitPaise: 152_250 });
  });
  it('a price that opens beyond the stop is not filled at the stop but at that worse price', async () => {
    const r = await play(set({}, { '13:46': IN, '13:50': [148_500, 148_500, 148_500, 148_500] }));
    expect(r.positions[0]!.exitPaise!).toBeLessThanOrEqual(148_470);
  });
  it('both sets share the limits: with one trade allowed, the second set is refused by G4', async () => {
    const sets = [{ name: 'tuned', signal: { ...signal, adx_min: 19 }, limits }, { name: 'default', signal, limits }];
    const two = await play(set({}, { '13:46': IN }), cfg({ sets, limits: { ...limits, max_open_positions: 2 } }));
    expect(two.positions).toHaveLength(2);
    const one = await play(set({}, { '13:46': IN }), cfg({ sets: sets.map((s) => ({ ...s, limits: { ...limits, max_open_positions: 1 } })) }));
    expect(one.positions).toHaveLength(1);
    expect(one.journal.find((j) => j.kind === 'SKIPPED')?.code).toBe('G4');
  });
  it('an index signal buys the option at its own price, and is only reported when no price was saved', async () => {
    const index = { watches: [nifty], minutes: (id: string, day: string) => (id === call.id ? minutesOf(day, 0.1) : minutesOf(day, 15.75)) };
    const big = cfg({ sets: [{ name: 'default', signal, limits: { ...limits, capital_rupees: 1_000_000 } }] });
    const bought = await play(set({ ...index, options: () => [call] }), big);
    expect(bought.errors).toEqual([]);
    expect(bought.positions).toMatchObject([{ state: 'CLOSED', side: 'BUY', instrument: { symbol: 'NIFTYCE' } }]);
    expect(bought.noPrice).toEqual([]);

    const lost = await play(set(index), big);
    expect(lost.positions).toEqual([]);
    expect(lost.noPrice).toMatchObject([{ underlying: 'NIFTY', signal: 'LONG', kind: 'SKIPPED' }]);
    const holes = await play(set({ ...index, options: () => [call], minutes: (id, day) => (id === call.id ? [] : minutesOf(day, 15.75)) }), big);
    expect(holes.positions).toEqual([]);
    expect(holes.noPrice).toHaveLength(1);
  });
  it('a missing candle means no check, and it is reported', async () => {
    const r = await play(set({ quarters: (_id, day) => quarters.filter((c) => dayOf(c) === day && istTime(c.ts) !== '10:00') }));
    expect(r.positions).toEqual([]);
    expect(r.notChecked).toEqual([{ underlying: STOCK.underlying, day: DAY }]);
  });
  it('D88: a day on which stocks stopped at 15:15 still warms up the indicators, a day with a hole does not', async () => {
    const short = (day: string) => quarters.filter((c) => dayOf(c) === day && (day === DAY || istTime(c.ts) < '15:15'));
    const signals = async (o: Partial<PastPrices>) => (await play(set({ quarters: (_id, day) => short(day), ...o }))).positions.length;
    expect(await signals({})).toBe(0);
    expect(await signals({ stockCandles: (day) => (day < DAY ? 24 : 25) })).toBe(1);
    const hole = (_id: string, day: string) => quarters.filter((c) => dayOf(c) === day && (day === DAY || istTime(c.ts) !== '12:00'));
    expect(await signals({ quarters: hole, stockCandles: (day) => (day < DAY ? 24 : 25) })).toBe(0);
  });
  it('never looks ahead: changing what comes after a trade closed changes nothing about it', async () => {
    const before = { '13:46': IN, '13:50': [150_000, 153_000, 149_900, 150_000] } as Record<string, [number, number, number, number]>;
    const [a, b] = [await play(set({}, before)), await play(set({}, { ...before, '13:51': [1000, 900_000, 1000, 1000] }))];
    const of = (r: typeof a) => r.positions.map((p) => [p.entryPaise, p.exitPaise, p.net, p.closedAt]);
    expect(of(a)).toEqual(of(b));
  });
});
