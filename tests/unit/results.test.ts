import { expect, it } from 'vitest';
import { summarise } from '../../core/results.ts';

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
