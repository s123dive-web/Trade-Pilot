import { describe, expect, it } from 'vitest';
import { lossFloor, runGates, type GateId, type GateInput } from '../../core/gates.ts';
import { MINUTE, fromIst } from '../../core/time.ts';
import { strategy } from '../fixtures/load.ts';

const now = fromIst('2026-12-23', '10:00');
const good: GateInput = {
  mode: 'LIVE', now, kind: 'STOCK', killOn: false, sessionValid: true, dayStatus: { kind: 'TRADING' },
  dayPnl: 0, capitalPaise: 20_000_000, maxDailyLossPct: 4, dayLossBreached: false, longLoss: null,
  tradesToday: 0, maxTradesPerDay: 4, openPositions: 0, maxOpenPositions: 2,
  busyOnUnderlying: false, sameWayIndices: [], lastExitOnUnderlying: null,
  quote: { bid: 100_000, ask: 100_050, ltp: 100_000, ts: now - 1000 },
  qty: 10, targetProfit: 15_000, estimatedCharges: 5_000,
  signalCloseTs: now, entryFrom: '09:45', entryTo: '14:45', squareOff: '15:10',
  marginAvailable: 1_000_000, orderValue: 1_000_000,
  direction: 'LONG', name: 'MADEUP', circuit: { upper: 110_000, lower: 90_000, ts: now },
};
const failed = (over: Partial<GateInput>): GateId | null => runGates({ ...good, ...over }, strategy.gates).failed?.id ?? null;

describe('O4 gates', () => {
  it('a clean signal passes all twelve, in order', () => {
    const r = runGates(good, strategy.gates);
    expect(r.failed).toBeNull();
    expect(r.results.map((x) => x.id)).toEqual(['G1', 'G2', 'G3', 'G4', 'G5', 'G6', 'G7', 'G8', 'G9', 'G10', 'G11', 'G12']);
  });
  it('stops at the first failure', () => {
    const r = runGates({ ...good, killOn: true, sessionValid: false }, strategy.gates);
    expect(r.failed?.id).toBe('G1');
    expect(r.results).toHaveLength(1);
  });
  it('G1 kill switch', () => expect(failed({ killOn: true })).toBe('G1'));
  it('G2 session and trading day', () => {
    expect(failed({ sessionValid: false })).toBe('G2');
    expect(failed({ dayStatus: { kind: 'CLOSED', why: 'x' } })).toBe('G2');
    expect(failed({ dayStatus: { kind: 'UNKNOWN', why: 'x' } })).toBe('G2');
    expect(failed({ mode: 'REPLAY', sessionValid: false })).toBeNull();
  });
  it('G3 daily loss: must stay above the floor, and a breach lasts all day', () => {
    const floor = lossFloor(good.capitalPaise, 4);
    expect(floor).toBe(-800_000);
    expect(failed({ dayPnl: floor })).toBe('G3');
    expect(failed({ dayPnl: floor + 1 })).toBeNull();
    expect(failed({ dayPnl: 500, dayLossBreached: true })).toBe('G3');
    expect(failed({ dayPnl: 500, longLoss: 'the weekly loss limit of 8% was reached' })).toBe('G3');
  });
  it('G4 counts', () => {
    expect(failed({ tradesToday: 4 })).toBe('G4');
    expect(failed({ tradesToday: 3 })).toBeNull();
    expect(failed({ openPositions: 2 })).toBe('G4');
  });
  it('G5 clash and 30-minute cooldown', () => {
    expect(failed({ busyOnUnderlying: true })).toBe('G5');
    expect(failed({ lastExitOnUnderlying: now - 30 * MINUTE + 1 })).toBe('G5');
    expect(failed({ lastExitOnUnderlying: now - 30 * MINUTE })).toBeNull();
  });
  it('G5 the same index bet twice (D60)', () => {
    expect(failed({ kind: 'OPTION', sameWayIndices: ['NIFTY'] })).toBe('G5');
    expect(runGates({ ...good, sameWayIndices: ['NIFTY'] }, strategy.gates).failed?.detail).toContain('NIFTY is already in a trade in the same direction');
  });
  it('G6 liquidity', () => {
    const q = (bid: number | null, ask: number | null, ltp: number) => ({ bid, ask, ltp, ts: now });
    expect(failed({ quote: null })).toBe('G6');
    expect(failed({ quote: q(null, 100, 100) })).toBe('G6');
    expect(failed({ quote: q(100_000, 100_100, 100_000) })).toBeNull(); // exactly 0.1%
    expect(failed({ quote: q(100_000, 100_105, 100_000) })).toBe('G6');
    expect(failed({ kind: 'OPTION', quote: q(10_000, 10_050, 10_000) })).toBeNull(); // exactly 0.5%
    expect(failed({ kind: 'OPTION', quote: q(10_000, 10_055, 10_000) })).toBe('G6');
    expect(failed({ kind: 'OPTION', quote: q(1_995, 1_995, 1_995) })).toBe('G6');
    expect(failed({ kind: 'OPTION', quote: q(2_000, 2_000, 2_000) })).toBeNull();
    expect(failed({ quote: q(100_010, 100_000, 100_000) })).toBe('G6'); // crossed book
  });
  it('G7 worth it after costs', () => {
    expect(failed({ targetProfit: 14_999 })).toBe('G7');
    expect(failed({ targetProfit: 15_000 })).toBeNull();
  });
  it('G8 time window', () => {
    expect(failed({ signalCloseTs: fromIst('2026-12-23', '14:46') })).toBe('G8');
    expect(failed({ now: fromIst('2026-12-23', '15:10'), quote: { ...good.quote!, ts: fromIst('2026-12-23', '15:10') } })).toBe('G8');
  });
  it('G9 fresh prices: 5 seconds old is stale', () => {
    expect(failed({ quote: { ...good.quote!, ts: now - 5000 } })).toBe('G9');
    expect(failed({ quote: { ...good.quote!, ts: now - 4999 } })).toBeNull();
  });
  it('G10 margin, LIVE only', () => {
    expect(failed({ marginAvailable: 999_999 })).toBe('G10');
    expect(failed({ marginAvailable: null })).toBe('G10');
    expect(failed({ mode: 'PAPER', marginAvailable: null })).toBeNull();
  });
});
