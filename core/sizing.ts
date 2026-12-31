// O3 sizer.
import type { Direction, Limits, Side, TradeKind } from './types.ts';
import { floorRatio, roundToTick } from './money.ts';

export interface SizeInput {
  capitalPaise: number;
  riskPerTradePct: number;
  maxPositionPct: number;
  stopLossPct: number;
  entryPaise: number;
  lotSize: number;
  /** D99: the most the exchange takes in one order. Left out: not checked. */
  maxOrderQty?: number;
}
export interface SizeResult {
  qty: number;
  /** Before rounding down to whole lots. */
  byRisk: number;
  byCap: number;
  limitedBy: 'RISK' | 'CAP' | 'ORDER';
}

const wholeLots = (qty: number, lot: number): number => Math.floor(qty / lot) * lot;

export function sizePosition(i: SizeInput): SizeResult {
  const byRisk = floorRatio(i.capitalPaise, i.riskPerTradePct, i.entryPaise, i.stopLossPct);
  const byCap = floorRatio(i.capitalPaise, i.maxPositionPct, i.entryPaise, 100);
  const qty = Math.min(wholeLots(byRisk, i.lotSize), wholeLots(byCap, i.lotSize));
  const most = i.maxOrderQty === undefined ? qty : wholeLots(i.maxOrderQty, i.lotSize);
  return {
    qty: Math.min(qty, most),
    byRisk,
    byCap,
    limitedBy: most < qty ? 'ORDER' : byRisk <= byCap ? 'RISK' : 'CAP',
  };
}

export const stopPct = (l: Limits, kind: TradeKind): number => (kind === 'OPTION' ? l.stop_loss_pct_options : l.stop_loss_pct_stocks);
export const targetPct = (l: Limits, kind: TradeKind): number => (kind === 'OPTION' ? l.target_pct_options : l.target_pct_stocks);

/** The order side that opens a trade. Options are always bought to open (O2, N3). */
export const entrySide = (kind: TradeKind, direction: Direction): Side => (kind === 'OPTION' || direction === 'LONG' ? 'BUY' : 'SELL');
/** target null: the trade has none (D105). */
export interface Levels {
  stop: number;
  target: number | null;
}
export const opposite = (side: Side): Side => (side === 'BUY' ? 'SELL' : 'BUY');

/** False when a level is not a real price, or rounds to the entry price itself. Such a trade could not be protected. */
export const usableLevels = (entryPaise: number, l: Levels): boolean => l.stop > 0 && l.stop !== entryPaise && (l.target === null || (l.target > 0 && l.target !== entryPaise));

/** Levels a fixed amount away from the entry, for a strategy that counts in points (D103). */
export function pointLevels(entryPaise: number, side: Side, away: Levels, tickPaise: number): Levels {
  const sign = side === 'BUY' ? 1 : -1;
  return { stop: roundToTick(entryPaise - sign * away.stop, tickPaise), target: away.target === null ? null : roundToTick(entryPaise + sign * away.target, tickPaise) };
}
/** The stop-loss stays at one price and the target is so many times as far, for a strategy that takes it from a candle (D106). */
export function priceLevels(entryPaise: number, by: { stop: number; reward: number }, tickPaise: number): Levels {
  return { stop: by.stop, target: roundToTick(entryPaise + by.reward * (entryPaise - by.stop), tickPaise) };
}

export function exitLevels(entryPaise: number, side: Side, stopLossPct: number, target: number, tickPaise: number): { stop: number; target: number } {
  const sign = side === 'BUY' ? 1 : -1;
  return {
    stop: roundToTick(entryPaise * (1 - (sign * stopLossPct) / 100), tickPaise),
    target: roundToTick(entryPaise * (1 + (sign * target) / 100), tickPaise),
  };
}
