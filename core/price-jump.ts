// D100: a stock whose price jumped overnight, for example because the company was split up (a demerger).
import { formatRupees } from './money.ts';
import { dayWords, istDate } from './time.ts';
import type { Candle } from './types.ts';

/** A change this large from one day's last price to the next day's first one, in percent of the old price, is not taken as normal trading. */
export const MAX_JUMP_PCT = 10;

export interface PriceJump {
  day: string;
  /** Last price before it and first price after it, in paise. */
  from: number;
  to: number;
}

/**
 * The newest such jump inside these candles, or null. The averages are worked out from the same candles, so a jump in them makes a false signal.
 * It ends by itself: when Zerodha corrects the older prices, or when the jump is older than the candles.
 */
export function priceJump(candles: Candle[]): PriceJump | null {
  for (let i = candles.length - 1; i > 0; i -= 1) {
    const [before, after] = [candles[i - 1]!, candles[i]!];
    if (istDate(before.ts) === istDate(after.ts)) continue;
    if (Math.abs(after.open - before.close) * 100 >= MAX_JUMP_PCT * before.close) return { day: istDate(after.ts), from: before.close, to: after.open };
  }
  return null;
}

export const jumpText = (j: PriceJump): string =>
  `the price jumped from ${formatRupees(j.from)} to ${formatRupees(j.to)} overnight into ${dayWords(j.day)}, which can come from a company split-up and would give a false signal`;
