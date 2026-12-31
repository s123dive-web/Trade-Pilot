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
  VWAP: 'a 15-minute candle closed on the other side of VWAP (PAPER test)',
  PROFIT_CHECK: 'profit was booked by the hourly check',
  TIME: 'it was 15:10, when every position is closed',
  DAILY_LOSS: 'the daily loss limit was reached',
  LOSS_LIMIT: 'the weekly or total loss limit was reached',
  KILL: 'the kill switch was on',
  NO_STOP_ORDER: 'a stop-loss order could not be placed',
  OUTSIDE: 'it was closed outside TradePilot',
  SWITCH: 'the owner switched from PAPER to LIVE',
};

export function takenText(o: { signal: string; side: 'BUY' | 'SELL'; qty: number; symbol: string; price: number; stop: number; target: number | null }): string {
  return `${o.signal} All gates passed, so an order was placed to ${o.side === 'BUY' ? 'buy' : 'sell'} ${o.qty} ${o.symbol} near ${formatRupees(o.price)}. Stop ${formatRupees(o.stop)}${o.target === null ? ', no target' : `, target ${formatRupees(o.target)}`}.`;
}
export function skippedText(signal: string, code: string, detail: string): string {
  return `${signal} Skipped at ${code}: ${detail}.`;
}
export function exitedText(o: { symbol: string; qty: number; exit: number; reason: string; note?: string | undefined; gross: number; charges: number; net: number }): string {
  return `Closed ${o.qty} ${o.symbol} at ${formatRupees(o.exit)} because ${EXIT_WORDS[o.reason] ?? o.reason}${o.note ? `: ${o.note}` : ''}. Net ${formatRupees(o.net)} after ${formatRupees(o.charges)} charges (gross ${formatRupees(o.gross)}).`;
}

/** The day in plain code. Shown when AI is off, and always kept. */
export function dayText(o: { signals: number; taken: number; skipped: { code: string }[]; notFilled: number; closed: { net: number; charges: number }[] }): string {
  const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
  const codes = [...new Set(o.skipped.map((s) => s.code))].join(', ');
  const net = o.closed.reduce((n, c) => n + c.net, 0);
  const charges = o.closed.reduce((n, c) => n + c.charges, 0);
  const parts = [`${count(o.signals, 'signal')}: ${o.taken} traded, ${o.skipped.length} skipped${codes ? ` (at ${codes})` : ''}.`];
  if (o.notFilled > 0) parts.push(`${count(o.notFilled, 'order')} not filled.`);
  if (o.closed.length > 0) parts.push(`${count(o.closed.length, 'trade')} closed: ${o.closed.filter((c) => c.net > 0).length} won, ${o.closed.filter((c) => c.net < 0).length} lost. Net ${formatRupees(net)} after ${formatRupees(charges)} charges.`);
  return parts.join(' ');
}
