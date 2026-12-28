import { readFileSync } from 'node:fs';
import type { Candle, ExecutionConfig, GateConfig, Limits, PaperTests, SignalConfig } from '../../core/types.ts';
import type { ChargesFile } from '../../core/costs.ts';
import { toPaise } from '../../core/money.ts';
import { fromIst, type HolidayFile } from '../../core/time.ts';

export const strategy = JSON.parse(readFileSync('config/strategy.json', 'utf8')) as {
  signal: SignalConfig;
  gates: GateConfig;
  execution: ExecutionConfig;
  paper_limits: Limits;
  paper_tests: PaperTests;
};
export const fixtureRates = JSON.parse(readFileSync('config/charges.replay-fixture.json', 'utf8')) as ChargesFile;
export const ownerRates = JSON.parse(readFileSync('config/charges.json', 'utf8')) as ChargesFile;
/** The two owner files as they were before anyone filled them in. */
export const emptyRates = JSON.parse(readFileSync('tests/fixtures/empty/charges.json', 'utf8')) as ChargesFile;
export const emptyHolidays = JSON.parse(readFileSync('tests/fixtures/empty/holidays.json', 'utf8')) as HolidayFile;
export const answerKey = JSON.parse(readFileSync('sample-data/answer_key.json', 'utf8')) as {
  signals: { candle_start: string; signal: string; close: number }[];
  sizing_cases: { name: string; capital: number; risk_pct: number; entry: number; sl_pct: number; lot: number; max_pos_pct: number; expected_qty: number }[];
  cost_fixture_rates: Record<'brokerage_flat' | 'stt_sell_pct' | 'txn_pct' | 'sebi_pct' | 'stamp_buy_pct' | 'gst_pct', number>;
  cost_case: { buy_value: number; sell_value: number; expected: Record<string, number>; gross_pnl: number; net_pnl: number };
};

const rows = (file: string): string[][] =>
  readFileSync(file, 'utf8')
    .trim()
    .split('\n')
    .slice(1)
    .map((l) => l.trim().split(','));

export function sampleCandles(): Candle[] {
  return rows('sample-data/candles_15m_SAMPLE.csv').map(([ts, o, h, l, c, v]) => {
    const [d, t] = ts!.split(' ');
    return { ts: fromIst(d!, t!), open: toPaise(+o!), high: toPaise(+h!), low: toPaise(+l!), close: toPaise(+c!), volume: +v! };
  });
}

const num = (s: string): number | null => (s === '' ? null : Number(s));
export function expectedRows() {
  return rows('sample-data/expected_indicators.csv').map(([ts, ema9, ema21, rsi14, adx14, vwap, long, short, signal]) => ({
    ts: ts!,
    emaFast: num(ema9!),
    emaSlow: num(ema21!),
    rsi: num(rsi14!),
    adx: num(adx14!),
    vwap: num(vwap!),
    long: long === 'True',
    short: short === 'True',
    signal: signal!,
  }));
}
