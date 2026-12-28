// D59: tuned values in the morning, default values once the morning's trades are done. PAPER only.
import { fromIst, istDate, MINUTE } from './time.ts';

/** The candle that closes at the last entry time is read up to a minute later, and the next one closes 15 minutes later. */
export const SWITCH_WAIT_MS = 5 * MINUTE;

/** When the morning of this day is over. lastEntry: the tuned set's last entry, HH:MM. */
export const morningEnds = (now: number, lastEntry: string): number => fromIst(istDate(now), lastEntry) + SWITCH_WAIT_MS;

/**
 * Worked out afresh each time from the clock and the open trades, so a restart changes nothing.
 * open: when each open trade was started. One from the afternoon never brings the morning back.
 */
export function setForNow(now: number, lastEntry: string, open: () => number[]): 'tuned' | 'default' {
  const end = morningEnds(now, lastEntry);
  return now < end || open().some((startedAt) => startedAt < end) ? 'tuned' : 'default';
}
