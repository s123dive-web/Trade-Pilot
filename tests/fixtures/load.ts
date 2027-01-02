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

type Side3 = 'LONG' | 'SHORT';
/** Made-up cases of change request 2. */
export const key3 = JSON.parse(readFileSync('sample-data/answer_key_3.json', 'utf8')) as {
  scan_cases: { id: string; closes_paise: number[]; expect: { scanned: true; tags: string[]; rsi: number; rsi_prev: number; high20_paise: number; ma20_paise: number; run_pct: number; range5_pct: number } | { scanned: false; why: string } }[];
  liquidity_case: { min_price_rupees: number; min_volume: number; rows: { symbol: string; close_paise: number; volume: number }[]; expect: { illiquid: string[]; order_most_traded_first: string[] } };
  timemachine: {
    fixture_file: string; replays: number; seed: number; window: number;
    cases: {
      id: string; trade_day: string; entry_slot: number; side: Side3; entry_paise: number; stop_paise: number; target_paise: number;
      expect: { figure: true; full_days: number; bars_left: number; target: number; stop: number; neither: number; green: number; median_close_paise: number; p5_close_paise: number; p95_close_paise: number; avg_R: number; r_at_target: number } | { figure: false; full_days: number; why: string };
    }[];
  };
  verdict_cases: { target: number; stop: number; neither: number; break_even_share: number | null; expect: { head: string; share_of_decided: number | null; neither_note: boolean } }[];
  risk_room_cases: { id: string; capital_paise: number; max_daily_loss_pct: number; realised_net_today_paise: number; open_positions: { side: Side3; qty: number; entry_paise: number; stop_paise: number }[]; this_trade_risk_paise: number; expect: { limit_paise: number; open_risk_paise: number; day_if_all_stop_paise: number; pass: boolean } }[];
  owner_alert_cases: { id: string; rule: { type: 'above' | 'below' | 'pct_move' | 'time'; price?: number; pct?: number; ref?: number; direction?: 'up' | 'down' | 'any'; at_minute?: number; rearm?: boolean }; steps: { price?: number; minute?: number }[]; expect: { rings_at_step_index: number[] } }[];
};
export const timeMachineBars = (): { day: string; bars: ([number, number, number, number] | null)[] }[] => JSON.parse(readFileSync('sample-data/timemachine_bars_SAMPLE.json', 'utf8')).days;
