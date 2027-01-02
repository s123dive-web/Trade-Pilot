// What the settings are called, on the Settings screen and in Activity.
import type { AlertSwitches } from './alerts.ts';
import type { Limits, PaperTests, SignalConfig } from './types.ts';

export const LIMITS: [Exclude<keyof Limits, 'max_weekly_loss_pct' | 'max_total_loss_pct'>, string][] = [
  ['capital_rupees', 'Capital (₹)'],
  ['risk_per_trade_pct', 'Risk per trade (% of capital)'],
  ['max_position_pct', 'Largest position (% of capital)'],
  ['max_daily_loss_pct', 'Daily loss limit (% of capital)'],
  ['max_open_positions', 'Open positions at once'],
  ['max_trades_per_day', 'Trades per day'],
  ['stop_loss_pct_options', 'Options: stop-loss (%)'],
  ['target_pct_options', 'Options: target (%)'],
  ['stop_loss_pct_stocks', 'Stocks: stop-loss (%)'],
  ['target_pct_stocks', 'Stocks: target (%)'],
];
/** LIVE stops for longer than a day too (D57). */
export const LIVE_LIMITS: [keyof Limits, string][] = LIMITS.flatMap(([k, label]): [keyof Limits, string][] =>
  k === 'max_daily_loss_pct' ? [[k, label], ['max_weekly_loss_pct', 'Weekly loss limit (% of capital)'], ['max_total_loss_pct', 'Total loss limit (% of capital)']] : [[k, label]],
);
export const SIGNAL: [Exclude<keyof SignalConfig, 'square_off'>, string][] = [
  ['ema_fast', 'Fast EMA (candles)'],
  ['ema_slow', 'Slow EMA (candles)'],
  ['rsi_period', 'RSI period (candles)'],
  ['adx_period', 'ADX period (candles)'],
  ['long_rsi_min', 'LONG: lowest RSI'],
  ['long_rsi_max', 'LONG: highest RSI'],
  ['short_rsi_min', 'SHORT: lowest RSI'],
  ['short_rsi_max', 'SHORT: highest RSI'],
  ['adx_min', 'Lowest ADX'],
  ['warmup_trading_days', 'Warm-up (trading days)'],
  ['entry_from', 'First entry (IST)'],
  ['entry_to', 'Last entry (IST)'],
];
export const TESTS: [keyof PaperTests, string][] = [
  ['pause_on', 'Midday pause'],
  ['pause_from', 'Pause from (IST)'],
  ['pause_to', 'Pause until (IST)'],
  ['vwap_exit_on', 'VWAP exit for stocks'],
  ['results_skip_on', 'Results-day skip for stocks'],
];

export const PROFIT_CHECK: [string, string][] = [['enabled', 'Hourly profit check']];
export const ALERTS: [keyof AlertSwitches, string][] = [
  ['live_trades', 'LIVE trades'],
  ['paper_trades', 'PAPER trades'],
  ['morning', 'Morning status at 09:00'],
  ['summary', 'Day summary at 15:40'],
  ['filings', 'New filings of watched stocks'],
  ['amounts', 'Show results in rupees'],
];
export const RISK_ROOM: [string, string][] = [['enabled', 'Keep room in the daily loss limit']];

type Values = Record<string, unknown>;
const show = (v: unknown): string => (v === null || v === undefined || v === '' ? 'empty' : typeof v === 'boolean' ? (v ? 'on' : 'off') : typeof v === 'number' ? v.toLocaleString('en-IN') : String(v));

/** "Trades per day 4 to 6", one for each value that differs. */
export function changes(names: [string, string][], before: object, after: object): string[] {
  const [a, b] = [before as Values, after as Values];
  return names.filter(([k]) => a[k] !== b[k]).map(([k, name]) => `${name} ${show(a[k])} to ${show(b[k])}`);
}
/** "added X", "removed Y". */
export function listChanges(before: string[], after: string[]): string[] {
  const added = after.filter((x) => !before.includes(x));
  const removed = before.filter((x) => !after.includes(x));
  return [added.length > 0 && `added ${added.join(', ')}`, removed.length > 0 && `removed ${removed.join(', ')}`].filter((x) => x !== false);
}

/** D92: with 3 indices, two reads of every name still fit between 35 and 90 seconds after a candle closes (D14). */
export const MAX_STOCKS = 50;
