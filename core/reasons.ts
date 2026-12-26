// Plain-code reasons for the journal. These are what the owner sees when AI is off.
import type { Direction } from './types.ts';
import { formatRupees } from './money.ts';

export interface ReasonIndicators {
  emaFast: number | null;
  emaSlow: number | null;
  rsi: number | null;
  adx: number | null;
  vwap: number | null;
}

export function signalText(direction: Direction, i: ReasonIndicators, useVwap: boolean): string {
  const word = direction === 'LONG' ? 'above' : 'below';
  const vwap = useVwap && i.vwap !== null ? `, price ${word} VWAP` : '';
  return `${direction} signal: fast EMA ${word} slow EMA, RSI ${i.rsi?.toFixed(1)}, ADX ${i.adx?.toFixed(1)}${vwap}.`;
}

export const EXIT_WORDS: Record<string, string> = {
  STOP: 'the stop-loss was hit',
  TARGET: 'the target was reached',
  OPPOSITE_SIGNAL: 'an opposite signal fired',
  TIME: 'it was 15:10, when every position is closed',
  DAILY_LOSS: 'the daily loss limit was reached',
  KILL: 'the kill switch was on',
  NO_STOP_ORDER: 'a stop-loss order could not be placed',
};

export function takenText(o: { signal: string; side: 'BUY' | 'SELL'; qty: number; symbol: string; price: number; stop: number; target: number }): string {
  return `${o.signal} All gates passed, so an order was placed to ${o.side === 'BUY' ? 'buy' : 'sell'} ${o.qty} ${o.symbol} near ${formatRupees(o.price)}. Stop ${formatRupees(o.stop)}, target ${formatRupees(o.target)}.`;
}
export function skippedText(signal: string, code: string, detail: string): string {
  return `${signal} Skipped at ${code}: ${detail}.`;
}
export function exitedText(o: { symbol: string; qty: number; exit: number; reason: string; gross: number; charges: number; net: number }): string {
  return `Closed ${o.qty} ${o.symbol} at ${formatRupees(o.exit)} because ${EXIT_WORDS[o.reason] ?? o.reason}. Net ${formatRupees(o.net)} after ${formatRupees(o.charges)} charges (gross ${formatRupees(o.gross)}).`;
}
