import { expect, it } from 'vitest';
import { splits, summarise } from '../../core/results.ts';

const t = (closedAt: number, net: number, day = 'd1') => ({ closedAt, day, net, gross: net + 10, charges: 10 });

it('Results: curve, win rate, largest loss, longest losing run and charges, sorted by close time', () => {
  const r = summarise([t(5, -300, 'd2'), t(1, 500), t(2, -100), t(3, -200), t(4, 0), t(6, -50, 'd2')]);
  expect(r.curve.map((p) => p.net)).toEqual([500, 400, 200, 200, -100, -150]);
  expect(r).toMatchObject({ trades: 6, sessions: 2, net: -150, charges: 60, gross: -90, wins: 1, losses: 4, largestLoss: -300, longestLosingRun: 2 });
  expect(r.winRatePct).toBeCloseTo(16.667, 2);
});
it('Results: no trades gives no win rate, not 0%', () => {
  expect(summarise([])).toMatchObject({ trades: 0, winRatePct: null, largestLoss: null, longestLosingRun: 0, curve: [] });
});

it('Results: the same trades by instrument, by kind and by how they ended, the largest loss first', () => {
  const s = (net: number, underlying: string, kind: 'STOCK' | 'OPTION', reason: string) => ({ ...t(1, net), underlying, kind, reason });
  const r = splits([s(-300, 'NIFTY', 'OPTION', 'STOP'), s(500, 'INFY', 'STOCK', 'TARGET'), s(-100, 'INFY', 'STOCK', 'STOP'), s(50, 'NIFTY', 'OPTION', 'TIME')]);
  expect(r.underlying).toEqual([{ name: 'NIFTY', trades: 2, wins: 1, net: -250 }, { name: 'INFY', trades: 2, wins: 1, net: 400 }]);
  expect(r.kind.map((p) => [p.name, p.net])).toEqual([['OPTION', -250], ['STOCK', 400]]);
  expect(r.reason.map((p) => [p.name, p.trades, p.net])).toEqual([['STOP', 2, -400], ['TIME', 1, 50], ['TARGET', 1, 500]]);
  expect(splits([])).toEqual({ underlying: [], kind: [], reason: [] });
});
