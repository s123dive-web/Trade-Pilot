// O13: the rules of the PAPER tests. Whether one helps is not known (U12). Only the PAPER engine calls these (S11).
import { istMsOfDay, MINUTE, parseHhmm } from './time.ts';
import type { Direction, PaperTests, TradeKind } from './types.ts';

export const VWAP_EXIT = 'vwap-exit';

/** T1: the candle closes at or after the start of the pause and before its end. */
export function inPause(t: PaperTests, signalCloseTs: number): boolean {
  if (!t.pause_on) return false;
  const at = istMsOfDay(signalCloseTs);
  return at >= parseHhmm(t.pause_from) * MINUTE && at < parseHhmm(t.pause_to) * MINUTE;
}
export const pauseText = (t: PaperTests): string => `no new trades from ${t.pause_from} to ${t.pause_to} (midday pause test)`;

/** What a trade opened now is marked with. It keeps the mark until it closes. */
export function markFor(t: PaperTests | undefined, kind: TradeKind): string | undefined {
  if (t?.pause_on) return `pause ${t.pause_from}-${t.pause_to}`;
  return t?.vwap_exit_on && kind === 'STOCK' ? VWAP_EXIT : undefined;
}

/** T2: the candle closed on the wrong side of VWAP. Equal, or no VWAP: no exit. */
export function leavesVwap(p: { kind: TradeKind; test?: string | undefined; direction: Direction }, closeRupees: number, vwap: number | null): boolean {
  if (p.kind !== 'STOCK' || p.test !== VWAP_EXIT || vwap === null) return false;
  return p.direction === 'LONG' ? closeRupees < vwap : closeRupees > vwap;
}

/** The mark in words, for the Results screen. */
export function markWords(mark: string): string {
  const pause = /^pause (.+)-(.+)$/.exec(mark);
  return pause ? `Midday pause, ${pause[1]} to ${pause[2]}` : mark === VWAP_EXIT ? 'VWAP exit, stocks' : mark;
}
