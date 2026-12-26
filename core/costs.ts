// O5: one pure function for charges. Rates always come from a file, never from this code (U3).
import type { Exchange, Side, TradeKind } from './types.ts';

export interface SegmentRates {
  brokerage_type: 'flat' | 'lower_of' | null;
  brokerage_pct: number | null;
  brokerage_cap_rupees: number | null;
  stt_sell_pct: number | null;
  transaction_pct: Partial<Record<Exchange, number | null>>;
  sebi_pct: number | null;
  stamp_buy_pct: number | null;
  gst_pct: number | null;
}
export interface ChargesFile {
  verified_on: string | null;
  source?: string;
  segments: { stock_intraday: SegmentRates; index_options: SegmentRates };
}

/** One executed order. Several fills of one order are one entry here, because brokerage is per executed order. */
export interface ExecutedOrder {
  side: Side;
  qty: number;
  pricePaise: number;
}

export interface Charges {
  brokerage: number;
  stt: number;
  transaction: number;
  sebi: number;
  stamp: number;
  gst: number;
  /** Paise. The exact sum, rounded once. */
  total: number;
}

const isRate = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;

/** Names of everything still missing. Empty means the file can be used. */
export function missingCharges(file: ChargesFile): string[] {
  const missing: string[] = [];
  if (!file.verified_on || !/^\d{4}-\d{2}-\d{2}$/.test(file.verified_on)) missing.push('verified_on');
  for (const [name, exchanges] of [['stock_intraday', ['NSE']], ['index_options', ['NFO', 'BFO']]] as const) {
    const s = file.segments?.[name];
    if (!s) {
      missing.push(name);
      continue;
    }
    if (s.brokerage_type !== 'flat' && s.brokerage_type !== 'lower_of') missing.push(`${name}.brokerage_type`);
    if (s.brokerage_type !== 'flat' && !isRate(s.brokerage_pct)) missing.push(`${name}.brokerage_pct`);
    for (const key of ['brokerage_cap_rupees', 'stt_sell_pct', 'sebi_pct', 'stamp_buy_pct', 'gst_pct'] as const) {
      if (!isRate(s[key])) missing.push(`${name}.${key}`);
    }
    for (const ex of exchanges) if (!isRate(s.transaction_pct?.[ex])) missing.push(`${name}.transaction_pct.${ex}`);
  }
  return missing;
}

function need(value: number | null | undefined, name: string): number {
  if (!isRate(value)) throw new Error(`Charge rate missing: ${name}`);
  return value;
}

export function computeCharges(orders: ExecutedOrder[], kind: TradeKind, exchange: Exchange, file: ChargesFile): Charges {
  const r = kind === 'OPTION' ? file.segments.index_options : file.segments.stock_intraday;
  const cap = need(r.brokerage_cap_rupees, 'brokerage_cap_rupees') * 100;
  const txnPct = need(r.transaction_pct[exchange], `transaction_pct.${exchange}`);
  let buy = 0;
  let sell = 0;
  let brokerage = 0;
  for (const o of orders) {
    const value = o.qty * o.pricePaise;
    if (value === 0) continue;
    if (o.side === 'BUY') buy += value;
    else sell += value;
    brokerage += r.brokerage_type === 'flat' ? cap : Math.min((value * need(r.brokerage_pct, 'brokerage_pct')) / 100, cap);
  }
  const turnover = buy + sell;
  const transaction = (turnover * txnPct) / 100;
  const sebi = (turnover * need(r.sebi_pct, 'sebi_pct')) / 100;
  const stamp = (buy * need(r.stamp_buy_pct, 'stamp_buy_pct')) / 100;
  // STT is on the sell side, rounded to the nearest rupee.
  const stt = Math.round((sell * need(r.stt_sell_pct, 'stt_sell_pct')) / 10_000) * 100;
  const gst = ((brokerage + transaction + sebi) * need(r.gst_pct, 'gst_pct')) / 100;
  return {
    brokerage: Math.round(brokerage),
    stt,
    transaction: Math.round(transaction),
    sebi: Math.round(sebi),
    stamp: Math.round(stamp),
    gst: Math.round(gst),
    total: Math.round(brokerage + stt + transaction + sebi + stamp + gst),
  };
}

export function grossPnl(orders: ExecutedOrder[]): number {
  return orders.reduce((sum, o) => sum + (o.side === 'SELL' ? 1 : -1) * o.qty * o.pricePaise, 0);
}
