// O11: what the limits really allow, in rupees. Integer paise, exact like the Sizer.
import { computeCharges, missingCharges, type ChargesFile } from './costs.ts';
import { formatRupees, PCT_ONE, scaledPct, toPaise } from './money.ts';
import type { Limits, TradeKind } from './types.ts';

/** The share of trades that must reach the target. pct is null when no share covers the charges. */
export interface BreakEven {
  chargesWin: number;
  chargesLoss: number;
  pct: number | null;
}
export interface KindInRupees {
  limitedBy: 'RISK' | 'CAP';
  /** The most one trade loses at its stop-loss, before charges. */
  risk: number;
  /** The largest position. */
  value: number;
  /** null while config/charges.json is not complete. */
  breakEven: BreakEven | null;
}
export interface LimitsInRupees {
  capital: number;
  cap: number;
  options: KindInRupees;
  stocks: KindInRupees;
  optionsAtOnce: number;
  stocksAtOnce: number;
  /** Every trade that can be open at once hits its stop-loss together. */
  worst: number;
  daily: number;
  worstAboveDaily: boolean;
  /** LIVE only (D57). */
  weekly: number | null;
  total: number | null;
}
export interface Watched {
  indices: number;
  stocks: number;
}

/** The value of `amount` moved by a percentage, to the nearest paisa. */
const moved = (amount: bigint, pct: bigint): number => Number((amount * (PCT_ONE + pct) * 2n + PCT_ONE) / (PCT_ONE * 2n));

function breakEven(value: number, kind: TradeKind, targetPct: bigint, stopPct: bigint, charges: ChargesFile): BreakEven {
  const costs = (exit: number): number =>
    computeCharges([{ side: 'BUY', qty: 1, pricePaise: value }, { side: 'SELL', qty: 1, pricePaise: exit }], kind, kind === 'OPTION' ? 'NFO' : 'NSE', charges).total;
  const [win, loss] = [moved(BigInt(value), targetPct), moved(BigInt(value), -stopPct)];
  const [chargesWin, chargesLoss] = [costs(win), costs(loss)];
  const winNet = win - value - chargesWin;
  const lossNet = value - loss + chargesLoss;
  return { chargesWin, chargesLoss, pct: winNet > 0 ? (lossNet / (winNet + lossNet)) * 100 : null };
}

export function limitsInRupees(l: Limits, watched: Watched, maxSameWayIndexTrades: number, charges: ChargesFile): LimitsInRupees {
  const capital = toPaise(l.capital_rupees);
  const c = BigInt(capital);
  const share = (pct: number): number => Number((c * scaledPct(pct)) / PCT_ONE);
  const [riskPct, capPct] = [scaledPct(l.risk_per_trade_pct), scaledPct(l.max_position_pct)];
  const complete = missingCharges(charges).length === 0;

  const forKind = (kind: TradeKind, stop: number, target: number): KindInRupees => {
    const stopPct = scaledPct(stop);
    // Both sides of O11 item 2 times 100, so nothing is rounded before the comparison.
    const byRisk = riskPct * PCT_ONE <= capPct * stopPct;
    const risk = Number(byRisk ? (c * riskPct) / PCT_ONE : (c * capPct * stopPct) / (PCT_ONE * PCT_ONE));
    const value = Number(byRisk ? (c * riskPct) / stopPct : (c * capPct) / PCT_ONE);
    return { limitedBy: byRisk ? 'RISK' : 'CAP', risk, value, breakEven: complete ? breakEven(value, kind, scaledPct(target), stopPct, charges) : null };
  };
  const options = forKind('OPTION', l.stop_loss_pct_options, l.target_pct_options);
  const stocks = forKind('STOCK', l.stop_loss_pct_stocks, l.target_pct_stocks);

  // One option trade per direction (D60), so up and down together are twice that. The kind that risks more goes first.
  const open = l.max_open_positions;
  const optionsMax = Math.min(open, 2 * maxSameWayIndexTrades, watched.indices);
  const optionsFirst = options.risk >= stocks.risk;
  const stocksAtOnce = Math.min(optionsFirst ? open - optionsMax : open, watched.stocks);
  const optionsAtOnce = optionsFirst ? optionsMax : Math.min(open - stocksAtOnce, optionsMax);
  const worst = optionsAtOnce * options.risk + stocksAtOnce * stocks.risk;
  const daily = share(l.max_daily_loss_pct);
  return {
    capital, cap: share(l.max_position_pct), options, stocks, optionsAtOnce, stocksAtOnce, worst, daily, worstAboveDaily: worst > daily,
    weekly: l.max_weekly_loss_pct == null ? null : share(l.max_weekly_loss_pct), total: l.max_total_loss_pct == null ? null : share(l.max_total_loss_pct),
  };
}

export interface LimitsText {
  risk: string;
  worst: string;
  /** null when the worst case stays inside the daily loss limit. */
  warning: string | null;
  breakEven: string;
  kept: string;
}

/** O11 item 6, word for word. */
export function limitsText(r: LimitsInRupees): LimitsText {
  const rs = (paise: number): string => formatRupees(paise, 0);
  const count = (n: number, one: string): string => `${n} ${one}${n === 1 ? '' : 's'}`;
  const held = [r.options.limitedBy === 'CAP' && 'an option trade', r.stocks.limitedBy === 'CAP' && 'a stock trade'].filter((x) => x !== false);
  const heldText = held.length === 0 ? '' : ` The largest position of ${rs(r.cap)} holds ${held.join(' and ')} to that.`;
  const open = [r.optionsAtOnce > 0 && count(r.optionsAtOnce, 'option trade'), r.stocksAtOnce > 0 && count(r.stocksAtOnce, 'stock trade')].filter((x) => x !== false);
  const longer = r.weekly !== null && r.total !== null ? `, the week ${rs(r.weekly)}, or LIVE in all ${rs(r.total)}` : '';
  const together = open.length === 0 ? 'The watchlist is empty, so no trade can be open.' : `If every trade that can be open at once hit its stop-loss together: about ${rs(r.worst)} (${open.join(', ')}).`;
  return {
    risk: `With ${rs(r.capital)}: an option trade risks up to ${rs(r.options.risk)} and a stock trade up to ${rs(r.stocks.risk)}.${heldText}`,
    worst: `${together} Everything closes when the day is down ${rs(r.daily)}${longer}.`,
    warning: r.worstAboveDaily ? 'That is more than the daily loss limit, so one bad moment could pass it.' : null,
    breakEven: breakEvenText(r),
    kept: 'After losses, new trades are sized on what is left. A price that jumps past the stop-loss can lose more. Whole lots and whole shares make a trade smaller, never larger.',
  };
}

function breakEvenText(r: LimitsInRupees): string {
  const kinds = [{ name: 'option', even: r.options.breakEven }, { name: 'stock', even: r.stocks.breakEven }];
  if (kinds.some((k) => k.even === null)) return 'How many trades must win to cover the charges is not known, because config/charges.json is not filled in.';
  const can = kinds.flatMap((k) => (k.even!.pct === null ? [] : [`${Math.round(k.even!.pct)} in 100 ${k.name} trades`]));
  const never = kinds.filter((k) => k.even!.pct === null).map((k) => `No share of winners covers the charges of ${k.name} trades: even at the target they lose money.`);
  const must = can.length === 0 ? [] : [`To cover losses and charges, about ${can.join(' and ')} must reach the target, if every trade ends at its stop-loss or its target. Many end at 15:10 instead.`];
  return [...must, ...never].join(' ');
}
