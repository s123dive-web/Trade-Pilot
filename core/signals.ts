// O2 conditions and signals.
import type { Candle, Direction, SignalConfig } from './types.ts';
import { computeIndicators, type IndicatorRow } from './indicators.ts';
import { candleClose, inEntryWindow } from './time.ts';

export interface ScanRow extends IndicatorRow {
  ts: number;
  close: number;
  long: boolean;
  short: boolean;
  signal: Direction | 'NONE';
}

export function conditions(row: IndicatorRow, closeRupees: number, useVwap: boolean, cfg: SignalConfig): { long: boolean; short: boolean } {
  const { emaFast, emaSlow, rsi, adx, vwap } = row;
  // While any indicator is still empty there is no signal.
  if (emaFast === null || emaSlow === null || rsi === null || adx === null) return { long: false, short: false };
  if (useVwap && vwap === null) return { long: false, short: false };
  const trending = adx >= cfg.adx_min;
  return {
    long: trending && emaFast > emaSlow && rsi >= cfg.long_rsi_min && rsi <= cfg.long_rsi_max && (!useVwap || closeRupees > vwap!),
    short: trending && emaFast < emaSlow && rsi >= cfg.short_rsi_min && rsi <= cfg.short_rsi_max && (!useVwap || closeRupees < vwap!),
  };
}

export interface Waiting {
  lean: Direction;
  /** Every rule of O2 that is not met. Empty: all are met, so the condition holds. */
  missing: string[];
}
/** What still stands between this candle and a signal, in plain words. Display only. null while an indicator is empty. */
export function waitingFor(row: IndicatorRow, closeRupees: number, useVwap: boolean, cfg: SignalConfig): Waiting | null {
  const { emaFast, emaSlow, rsi, adx, vwap } = row;
  if (emaFast === null || emaSlow === null || rsi === null || adx === null || (useVwap && vwap === null)) return null;
  const lean: Direction = emaFast >= emaSlow ? 'LONG' : 'SHORT';
  const [min, max] = lean === 'LONG' ? [cfg.long_rsi_min, cfg.long_rsi_max] : [cfg.short_rsi_min, cfg.short_rsi_max];
  const missing: string[] = [];
  if (emaFast === emaSlow) missing.push('the two EMAs are equal');
  if (rsi < min || rsi > max) missing.push(`RSI is ${rsi.toFixed(1)}, needs ${min} to ${max}`);
  if (adx < cfg.adx_min) missing.push(`ADX is ${adx.toFixed(1)}, needs ${cfg.adx_min} or more`);
  if (useVwap && !(lean === 'LONG' ? closeRupees > vwap! : closeRupees < vwap!)) missing.push(`price is not ${lean === 'LONG' ? 'above' : 'below'} VWAP`);
  return { lean, missing };
}

/** Scans completed candles, oldest first. useVwap is false for an index, which has no volume. */
export function scan(candles: Candle[], useVwap: boolean, cfg: SignalConfig): ScanRow[] {
  let prev = { long: false, short: false };
  return computeIndicators(candles, cfg).map((row, i) => {
    const c = candles[i]!;
    const now = conditions(row, c.close / 100, useVwap, cfg);
    const allowed = inEntryWindow(candleClose(c.ts), cfg.entry_from, cfg.entry_to);
    const signal = allowed && now.long && !prev.long ? 'LONG' : allowed && now.short && !prev.short ? 'SHORT' : 'NONE';
    prev = now;
    return { ...row, ts: c.ts, close: c.close, ...now, signal };
  });
}
