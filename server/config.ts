// Loads the files in config/ and sample-data/, and checks their shape at the edge (N6).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ChargesFile } from '../core/costs.ts';
import { toPaise } from '../core/money.ts';
import { checkNamedRules, type NamedRules } from '../core/named.ts';
import { checkScanConfig, type ScanConfig } from '../core/scan.ts';
import { fromIst, type HolidayFile } from '../core/time.ts';
import type { FiveYears, PastFigures, PastTest } from './api-types.ts';
import type { Candle, ExecutionConfig, GateConfig, Limits, PaperTests, SignalConfig } from '../core/types.ts';

const ROOT = join(import.meta.dirname, '..');
const readJson = (file: string): unknown => JSON.parse(readFileSync(join(ROOT, file), 'utf8'));
const isDate = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v));

export interface StrategyFile {
  signal: SignalConfig;
  gates: GateConfig;
  execution: ExecutionConfig;
  paper_limits: Limits;
  paper_tests: PaperTests;
}
export const loadStrategy = (): StrategyFile => readJson('config/strategy.json') as StrategyFile;
/** The owner's second set of strategy values (D55). null when the file is missing or broken: the default set still works. */
export function loadTuned(): unknown {
  try {
    return readJson('config/strategy-tuned.json');
  } catch {
    return null;
  }
}
export interface NamedStrategy {
  rules: NamedRules;
  about: string[];
  past: PastTest | null;
}
/** Shown only, so a file without it still trades. */
const MORE = ['average_win', 'average_loss', 'largest_win', 'largest_loss', 'deepest_fall', 'losing_run', 'charges', 'at_target', 'at_stop', 'other_end'] as const;
const figures = (x: PastFigures | undefined): boolean => x !== undefined && [x.trades, x.won, x.net_rupees, x.average_rupees].every(Number.isFinite) && (x.profit_factor === null || Number.isFinite(x.profit_factor));
const monthly = (list: unknown): boolean => Array.isArray(list) && list.every((m) => /^\d{4}-\d{2}$/.test(m?.month) && [m.trades, m.won, m.net_rupees].every(Number.isFinite));
const texts = (list: unknown): boolean => Array.isArray(list) && list.every((t) => typeof t === 'string');
const fiveYears = (f: FiveYears | undefined): boolean => f === undefined || (figures(f.all) && Array.isArray(f.years) && f.years.every((y) => figures(y) && /^\d{4}$/.test(y.year) && Number.isFinite(y.days) && (y.no_price === undefined || Number.isFinite(y.no_price))) && monthly(f.months) && texts(f.points));
function pastTest(raw: unknown): PastTest | null {
  const p = raw as PastTest | undefined;
  const whole = p && (p.more === undefined || MORE.every((k) => Number.isFinite(p.more![k])))
    && (p.months === undefined || monthly(p.months))
    && (p.points === undefined || texts(p.points))
    && fiveYears(p.five);
  return p && whole && isDate(p.from) && isDate(p.to) && Array.isArray(p.of) && typeof p.says === 'string' && p.of.every((x) => typeof x?.name === 'string' && figures(x)) ? p : null;
}
/** D103: the owner's own named strategies, one file each. One that is missing or broken is left out and does not trade. */
export function loadNamed(files: string[] = ['config/shraddha-1.json', 'config/shraddha-2.json', 'config/shraddha-3.json']): NamedStrategy[] {
  return files.flatMap((file) => {
    try {
      const raw = readJson(file) as { about?: unknown; past?: unknown };
      const rules = checkNamedRules(raw);
      return rules ? [{ rules, about: Array.isArray(raw.about) ? raw.about.filter((t) => typeof t === 'string') : [], past: pastTest(raw.past) }] : [];
    } catch {
      return [];
    }
  });
}
/** O20. null when the file is missing or a value is wrong. */
export function loadScanConfig(): ScanConfig | null {
  try {
    return checkScanConfig(readJson('config/scan.json'));
  } catch {
    return null;
  }
}
export const loadReplayCharges = (): ChargesFile => readJson('config/charges.replay-fixture.json') as ChargesFile;
export const loadCharges = (): ChargesFile => readJson('config/charges.json') as ChargesFile;

/** What the default and the tuned values did on the same past prices (D107). Shown only. */
export function loadPastValues(): { default: PastTest | null; tuned: PastTest | null } {
  try {
    const raw = readJson('config/past-values.json') as { default?: unknown; tuned?: unknown };
    return { default: pastTest(raw.default), tuned: pastTest(raw.tuned) };
  } catch {
    return { default: null, tuned: null };
  }
}

/** O16: what the replay of past days assumes, and the option expiries of days before the app kept them itself. */
export const loadHalfSpread = (): { stocks: number; options: number } => (readJson('config/history.json') as { half_spread_pct: { stocks: number; options: number } }).half_spread_pct;
/** D88: the candles a whole day of a stock had. For some months of 2026 trading in stocks stopped before the usual close. */
export function loadStockCandles(): (day: string) => number {
  const { from, to, candles, usual } = (readJson('config/history.json') as { stock_day: { from: string; to: string; candles: number; usual: number } }).stock_day;
  return (day) => (day >= from && day <= to ? candles : usual);
}
export const loadPastExpiries = (): Record<string, Record<string, string>> => (readJson('config/past-expiries.json') as { nearest: Record<string, Record<string, string>> }).nearest;

export function checkHolidays(raw: unknown): HolidayFile {
  const f = raw as Partial<HolidayFile>;
  const empty: HolidayFile = { verified_on: null, covers_from: null, covers_to: null, holidays: [] };
  if (!isDate(f.verified_on) || !isDate(f.covers_from) || !isDate(f.covers_to) || !Array.isArray(f.holidays)) return empty;
  // One bad date could hide a holiday, so a bad list makes every day unknown.
  if (!f.holidays.every((h) => isDate(h?.date) && typeof h.name === 'string')) return empty;
  return { verified_on: f.verified_on, covers_from: f.covers_from, covers_to: f.covers_to, holidays: f.holidays };
}
export const loadHolidays = (): HolidayFile => checkHolidays(readJson('config/holidays.json'));

/** D99: the most the exchange takes in one option order, by index. A value that is not usable is left out, and then that index is not traded. */
export function checkOrderLimits(raw: unknown): Record<string, number> {
  const f = raw as { verified_on?: unknown; most_in_one_order?: unknown } | null;
  if (!isDate(f?.verified_on) || typeof f.most_in_one_order !== 'object' || f.most_in_one_order === null) return {};
  return Object.fromEntries(Object.entries(f.most_in_one_order).filter(([, v]) => Number.isInteger(v) && v > 0));
}
export const loadOrderLimits = (): Record<string, number> => checkOrderLimits(readJson('config/order-limits.json'));

export function loadSampleCandles(): Candle[] {
  return readFileSync(join(ROOT, 'sample-data/candles_15m_SAMPLE.csv'), 'utf8')
    .trim()
    .split('\n')
    .slice(1)
    .map((line, i) => {
      const [ts, ...nums] = line.trim().split(',');
      const [open, high, low, close, volume] = nums.map(Number);
      const [date, time] = (ts ?? '').split(' ');
      if (!date || !time || nums.length !== 5 || nums.some((n) => !(Number(n) > 0))) throw new Error(`Sample candles: line ${i + 2} is not valid`);
      return { ts: fromIst(date, time), open: toPaise(open!), high: toPaise(high!), low: toPaise(low!), close: toPaise(close!), volume: volume! };
    });
}
