// Shared types. Money is integer paise. Times are UTC milliseconds.

export type Mode = 'REPLAY' | 'PAPER' | 'LIVE';
export type Direction = 'LONG' | 'SHORT';
export type Side = 'BUY' | 'SELL';
export type Exchange = 'NSE' | 'BSE' | 'NFO' | 'BFO';
/** What we trade. An index itself is never traded, only watched. */
export type TradeKind = 'STOCK' | 'OPTION';
export type InstrumentKind = TradeKind | 'INDEX';

export interface Instrument {
  /** exchange:tradingsymbol, unique per the Kite docs. */
  id: string;
  token: number;
  symbol: string;
  exchange: Exchange;
  kind: InstrumentKind;
  /** The name the owner watches: a stock symbol, or NIFTY, BANKNIFTY, SENSEX. */
  underlying: string;
  lotSize: number;
  tickPaise: number;
  expiry?: string;
  strikePaise?: number;
  optionType?: 'CE' | 'PE';
}

export interface Candle {
  /** Start of the candle. */
  ts: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

/** Best level first: price in paise and the quantity on offer there. */
export type Depth = [price: number, qty: number][];

export interface Quote {
  bid: number | null;
  ask: number | null;
  ltp: number;
  /** When this server received the tick. */
  ts: number;
  /** The best five levels of each side. Left out where they are not known. */
  bids?: Depth;
  asks?: Depth;
}

export interface SignalConfig {
  ema_fast: number;
  ema_slow: number;
  rsi_period: number;
  adx_period: number;
  long_rsi_min: number;
  long_rsi_max: number;
  short_rsi_min: number;
  short_rsi_max: number;
  adx_min: number;
  entry_from: string;
  entry_to: string;
  square_off: string;
  warmup_trading_days: number;
}

export interface GateConfig {
  cooldown_minutes: number;
  max_spread_pct_options: number;
  max_spread_pct_stocks: number;
  min_option_price_rupees: number;
  min_target_to_charges: number;
  max_tick_age_seconds: number;
  /** NIFTY, BANKNIFTY and SENSEX move together, so trades on them in one direction are one bet (D60). */
  max_same_way_index_trades: number;
  /** G11: how far a stock's price must stay from its circuit limit. */
  min_circuit_room_pct: number;
}

/** A stock's highest and lowest price allowed today, in paise, and when it was read. */
export interface CircuitLimits {
  upper: number;
  lower: number;
  ts: number;
}

/** O13: three unproven ideas, tried in PAPER only, one at a time. Times are HH:MM, or empty. */
export interface PaperTests {
  pause_on: boolean;
  pause_from: string;
  pause_to: string;
  vwap_exit_on: boolean;
  /** T3 (O21). Left out: off. */
  results_skip_on?: boolean;
}

export interface ExecutionConfig {
  entry_limit_offset_pct: number;
  entry_timeout_seconds: number;
  sl_limit_offset_pct_options: number;
  sl_limit_offset_pct_stocks: number;
  max_order_requests_per_second: number;
  max_order_requests_per_day: number;
  /** PAPER sends nothing to Zerodha, so it may use more (D78). */
  paper_max_order_requests_per_day: number;
}

export interface Limits {
  capital_rupees: number;
  risk_per_trade_pct: number;
  max_position_pct: number;
  max_daily_loss_pct: number;
  stop_loss_pct_options: number;
  target_pct_options: number;
  stop_loss_pct_stocks: number;
  target_pct_stocks: number;
  max_open_positions: number;
  max_trades_per_day: number;
  /** LIVE only (G3, D57). */
  max_weekly_loss_pct?: number;
  max_total_loss_pct?: number;
}

/** O21: whether a stock reports results today. NO means that no such filing was seen. */
export type ResultsToday = 'YES' | 'NO' | 'UNKNOWN';
