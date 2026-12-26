// O2 indicator definitions. Input prices are paise; output is in rupees. null means "not enough candles yet".
import type { Candle } from './types.ts';
import { istDate } from './time.ts';

export type Series = (number | null)[];

export function ema(closes: number[], n: number): Series {
  const out: Series = [];
  const k = 2 / (n + 1);
  let sum = 0;
  let prev: number | null = null;
  closes.forEach((close, i) => {
    if (prev === null) {
      sum += close;
      if (i === n - 1) prev = sum / n;
    } else {
      prev = close * k + prev * (1 - k);
    }
    out.push(prev);
  });
  return out;
}

export function rsi(closes: number[], n: number): Series {
  const out: Series = [];
  let gain = 0;
  let loss = 0;
  closes.forEach((close, i) => {
    if (i === 0) return void out.push(null);
    const change = close - closes[i - 1]!;
    const up = Math.max(change, 0);
    const down = Math.max(-change, 0);
    if (i <= n) {
      gain += up / n;
      loss += down / n;
      if (i < n) return void out.push(null);
    } else {
      gain = (gain * (n - 1) + up) / n;
      loss = (loss * (n - 1) + down) / n;
    }
    out.push(loss === 0 ? 100 : 100 - 100 / (1 + gain / loss));
  });
  return out;
}

export function adx(high: number[], low: number[], close: number[], n: number): Series {
  const out: Series = [];
  let tr = 0;
  let plus = 0;
  let minus = 0;
  let dxSum = 0;
  let value: number | null = null;
  high.forEach((h, i) => {
    if (i === 0) return void out.push(null);
    const l = low[i]!;
    const up = h - high[i - 1]!;
    const down = low[i - 1]! - l;
    const prevClose = close[i - 1]!;
    const curTr = Math.max(h - l, Math.abs(h - prevClose), Math.abs(l - prevClose));
    const curPlus = up > down && up > 0 ? up : 0;
    const curMinus = down > up && down > 0 ? down : 0;
    if (i <= n) {
      tr += curTr;
      plus += curPlus;
      minus += curMinus;
      if (i < n) return void out.push(null);
    } else {
      tr = tr - tr / n + curTr;
      plus = plus - plus / n + curPlus;
      minus = minus - minus / n + curMinus;
    }
    const pdi = tr === 0 ? 0 : (100 * plus) / tr;
    const mdi = tr === 0 ? 0 : (100 * minus) / tr;
    const dx = pdi + mdi === 0 ? 0 : (100 * Math.abs(pdi - mdi)) / (pdi + mdi);
    if (i < 2 * n - 1) {
      dxSum += dx;
    } else if (value === null) {
      value = (dxSum + dx) / n;
    } else {
      value = (value * (n - 1) + dx) / n;
    }
    out.push(value);
  });
  return out;
}

export function vwap(candles: Candle[]): Series {
  let day = '';
  let pv = 0;
  let volume = 0;
  return candles.map((c) => {
    const d = istDate(c.ts);
    if (d !== day) {
      day = d;
      pv = 0;
      volume = 0;
    }
    pv += ((c.high + c.low + c.close) / 300) * c.volume;
    volume += c.volume;
    return volume === 0 ? null : pv / volume;
  });
}

export interface IndicatorRow {
  emaFast: number | null;
  emaSlow: number | null;
  rsi: number | null;
  adx: number | null;
  vwap: number | null;
}

export function computeIndicators(
  candles: Candle[],
  cfg: { ema_fast: number; ema_slow: number; rsi_period: number; adx_period: number },
): IndicatorRow[] {
  const closes = candles.map((c) => c.close / 100);
  const fast = ema(closes, cfg.ema_fast);
  const slow = ema(closes, cfg.ema_slow);
  const r = rsi(closes, cfg.rsi_period);
  const a = adx(candles.map((c) => c.high / 100), candles.map((c) => c.low / 100), closes, cfg.adx_period);
  const v = vwap(candles);
  return candles.map((_, i) => ({ emaFast: fast[i]!, emaSlow: slow[i]!, rsi: r[i]!, adx: a[i]!, vwap: v[i]! }));
}
