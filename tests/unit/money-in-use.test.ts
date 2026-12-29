import { expect, it } from 'vitest';
import { peakUse } from '../../core/money-in-use.ts';

const t = (openedAt: number | null, closedAt: number | null, entryPaise: number, filledQty = 1) => ({ openedAt, closedAt, entryPaise, filledQty });

it('D90: the most money in open trades at one moment, and when that was', () => {
  // 100 alone, 100 + 300, then 300 alone, then 300 + 50.
  expect(peakUse([t(1, 5, 100), t(3, null, 150, 2), t(7, 9, 50)])).toEqual({ paise: 400, ts: 3, trades: 2 });
});
it('D90: money that comes back at the same moment can be used again', () => {
  expect(peakUse([t(1, 5, 100), t(5, 9, 100)])).toEqual({ paise: 100, ts: 1, trades: 1 });
});
it('D90: an order that never filled uses no money, and without trades there is no peak', () => {
  expect(peakUse([])).toBeNull();
  expect(peakUse([t(null, null, 100, 0)])).toBeNull();
});
