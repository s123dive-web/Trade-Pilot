// The shapes the browser receives. No secrets, tokens or account IDs (S2).
import type { AlertRule, AlertSwitches } from '../core/alerts.ts';
import type { GateId } from '../core/gates.ts';
import type { LiveCheck } from '../core/live-gate.ts';
import type { HowSure } from '../core/how-sure.ts';
import type { FilingTag } from '../core/filings.ts';
import type { ScanTag } from '../core/scan.ts';
import type { LimitsInRupees } from '../core/limits-in-rupees.ts';
import type { NamedRules } from '../core/named.ts';
import type { PeakUse } from '../core/money-in-use.ts';
import type { Part, Results, Splits } from '../core/results.ts';
import type { Direction, Limits, Mode, PaperTests, Side, SignalConfig } from '../core/types.ts';
import type { Agent, AgentState, JournalRow, PositionState } from '../engine/types.ts';

export type { Agent, AgentState, GateId, JournalRow, Results };

export type IndexName = 'NIFTY' | 'BANKNIFTY' | 'SENSEX';
export interface Settings {
  watchlist: { indices: IndexName[]; stocks: string[] };
  paper: Limits;
  /** No defaults with real money: null until the owner enters it (O3). */
  live: { [K in keyof Required<Limits>]: number | null };
  /** The square-off time is fixed, so it is not here. */
  signal: Omit<SignalConfig, 'square_off'>;
  /** D78: both sets trade side by side in PAPER; `signal` and the PAPER option limits then hold the default set. D59: tuned values until their last entry, then default values once the morning's trades have closed. `signal` and the PAPER option limits then hold what is in use right now. */
  strategy: {
    switchDaily: boolean;
    both?: boolean;
    /** D103: the named strategies that are on. Missing in settings saved before 31 Dec 2026, which means Shraddha 1 is on. */
    named?: string[];
    /** Only the named ones trade. The set chosen above waits. */
    namedOnly?: boolean;
  };
  /** O13. Missing in settings saved before 29 Dec 2026, which means both off. */
  tests: PaperTests;
  /** O15. Missing in settings saved before it existed, which means on. */
  profitCheck: { enabled: boolean };
  /** O23: G12 is checked. Missing in settings saved before 2 Jan 2027, which means off. */
  riskRoom: { enabled: boolean };
  /** O19. Missing in settings saved before 2 Jan 2027. */
  alerts: AlertSwitches & { rules: AlertRule[] };
  ai: { enabled: boolean; model: string };
  server: { static_ip: string };
}
/** The settings with what the limits mean in rupees (O11). live is null while a LIVE limit is empty. */
export interface SettingsPage extends Settings {
  inRupees: { paper: LimitsInRupees; live: LimitsInRupees | null };
}
/** What one button in Settings changes together (D55). LIVE limits and all other PAPER limits stay as they are. */
export interface StrategyValues {
  signal: Settings['signal'];
  paper: Pick<Limits, 'stop_loss_pct_options' | 'target_pct_options'>;
}
/** O17: what a named strategy did on past prices. Simulated, after charges. */
export interface PastTest {
  from: string;
  to: string;
  days: number;
  capital_rupees: number;
  of: (PastFigures & { name: string })[];
  says: string;
  /** Only the named strategies have these (D110). */
  more?: { average_win: number; average_loss: number; largest_win: number; largest_loss: number; deepest_fall: number; losing_run: number; charges: number; at_target: number; at_stop: number; other_end: number };
  months?: { month: string; trades: number; won: number; net_rupees: number }[];
  points?: string[];
  /** The same rules on each of the last five years, every year with the whole capital again (D115). */
  five?: FiveYears;
}
export interface PastFigures { trades: number; won: number; net_rupees: number; average_rupees: number; profit_factor: number | null }
export interface FiveYears {
  all: PastFigures;
  /** `no_price`: signals that made no trade, because the option has no saved price. */
  years: (PastFigures & { year: string; days: number; no_price?: number })[];
  /** Every month of every year, oldest first. */
  months: { month: string; trades: number; won: number; net_rupees: number }[];
  points: string[];
}
export interface StrategySets {
  default: StrategyValues;
  /** null when config/strategy-tuned.json cannot be used. */
  tuned: (StrategyValues & { tunedOn: string; about: string[]; limits: string[] }) | null;
  /** D103 */
  named: { rules: NamedRules; about: string[]; past: PastTest | null }[];
  /** What the two sets of values did on the same past prices. */
  past: { default: PastTest | null; tuned: PastTest | null };
}
/** Field name to what is wrong with it. */
export type SettingErrors = Record<string, string>;

/** O19 item 9: what the card "Alerts" in Settings shows. Never the token or the chat ID. */
export interface AlertsPage {
  /** Both values are in .env. */
  set: boolean;
  missing: string[];
  last: { ts: number; ok: boolean; text: string } | null;
  today: number;
  mostADay: number;
  waiting: number;
  /** By rule ID: when it last rang, whether it can ring again, and why it is not looked at now. */
  rules: Record<string, { rangAt: number | null; armed: boolean; notChecked: string | null }>;
}

/** O20: the last after-close scan. */
export interface ScanResult {
  ranAt: number;
  /** The day of the newest close. */
  upTo: string;
  asked: number;
  read: number;
  illiquid: number;
  /** Fewer than 30 closes. */
  short: number;
  scanned: number;
  rows: { symbol: string; close: number; tags: ScanTag[] }[];
}
export interface ScanPage {
  state: 'IDLE' | 'WAITING' | 'RUNNING';
  progress: { read: number; of: number } | null;
  result: ScanResult | null;
  /** Older than the last finished market day. */
  old: boolean;
  problem: string | null;
  loggedIn: boolean;
  marketOpen: boolean;
}

/** O21 item 6. */
export interface FilingsPage {
  /** Newest first. Plain text from outside the app. */
  items: { id: string; ts: number; symbol: string; tag: FilingTag; title: string; text: string; link: string | null }[];
  broken: { name: string; since: number; why: string }[];
  readAt: number | null;
  /** Stocks that report results today. */
  today: string[];
  /** false: the results calendar was not read well today. */
  known: boolean;
  /** Watched stocks that NSE's list of companies does not name. */
  unmatched: string[];
  watched: number;
}
/** O22: what is shown with a trade. */
export type Replay = { state: 'DONE'; head: string; text: string; after: string } | { state: 'NOT' | 'WAITING' | 'FAILED'; text: string };

export type Tone = 'info' | 'warn' | 'bad';
export interface Condition {
  id: 'KILL_ON' | 'STEP_FAILED' | 'DAY_LOSS' | 'WEEK_LOSS' | 'TOTAL_LOSS' | 'NEEDS_LOGIN' | 'DAY_UNKNOWN' | 'MARKET_CLOSED' | 'CHARGES_MISSING' | 'DATA_STALE' | 'INSTRUMENT_STOPPED' | 'MISMATCH' | 'LIVE_BLOCKED' | 'LIVE_OPEN' | 'FEED_PROBLEM' | 'CLOCK_WRONG' | 'NOT_COMPARED' | 'ACCOUNT_REFUSED' | 'ADDRESS_WRONG';
  tone: Tone;
  title: string;
  /** What to do next. */
  next: string;
  goTo?: 'connect' | 'settings';
}

export interface AgentView {
  id: Agent;
  name: string;
  job: string;
  state: AgentState;
  text: string;
  ts: number | null;
}

export interface OpenPosition {
  id: string;
  symbol: string;
  direction: Direction;
  side: Side;
  state: PositionState;
  qty: number;
  entry: number;
  stop: number;
  target: number | null;
  last: number | null;
  gross: number;
  charges: number;
  net: number;
  /** "default", "tuned", "other" or the name of a named strategy, only while there is something to tell apart (D78, D103). */
  set: string | null;
  /** D103: the index prices that end this trade. */
  byIndex?: { name: string; stop: number; target: number | null; moves?: true };
  /** null until the entry order is filled. */
  openedAt: number | null;
  /** O22. null while there is nothing to say. */
  replay?: Replay | null;
}
export interface ClosedPosition {
  id: string;
  symbol: string;
  direction: Direction;
  side: Side;
  qty: number;
  entry: number;
  exit: number;
  why: string;
  /** What the hourly profit check saw, or null (O15). */
  note: string | null;
  net: number;
  set: string | null;
  openedAt: number;
  closedAt: number;
}

export interface ChartData {
  symbol: string;
  /** Empty until the first candles have loaded. */
  candles: { ts: number; open: number; high: number; low: number; close: number }[];
  levels: { entry: number; stop: number; target: number | null } | null;
  marks: { ts: number; side: Side; exit: boolean }[];
  /** The two averages the rules compare (O2), in paise, one value per candle. null for an option contract, because the rules read its index. */
  averages: { fast: Average; slow: Average } | null;
}
export interface Average {
  /** Length in candles. */
  n: number;
  at: (number | null)[];
}

/** One watched instrument after its last finished candle. Display only. */
export interface Watching {
  name: string;
  /** Start of that candle, or null before the first one. */
  ts: number | null;
  close: number | null;
  lean: Direction | null;
  text: string;
}

export interface AppState {
  mode: Mode;
  /** S8 label for the mode. */
  label: string;
  now: number;
  /** "This replay" or "Today". Says what the four numbers cover. */
  period: string;
  numbers: { balance: number; trades: number; wins: number; losses: number };
  /** Today against the daily limits. net is realised plus open, after charges. */
  limits: { net: number; floor: number; trades: number; maxTrades: number };
  /** D90: the most money in open trades at one moment of `period`. null while no trade was opened. */
  peak: PeakUse | null;
  /** Journal counts for the same time as `period`. */
  flow: { signals: number; blocked: number; rows: number };
  watching: Watching[];
  /** O21: by watched stock. For looking at only. */
  marks: Record<string, { moving?: number; results?: true }>;
  /** Names in the owner's watchlist. */
  watchlist: number;
  kill: { on: boolean; why: string; ts: number };
  conditions: Condition[];
  agents: AgentView[];
  open: OpenPosition[];
  closed: ClosedPosition[];
  feed: { id: number; ts: number; agent: Agent; text: string }[];
  /** Open trades first, or else the last one traded. Then every watched index. */
  charts: ChartData[];
  /** Every watched stock, in the owner's order. Today shows one at a time. */
  stockCharts: ChartData[];
  replay: { index: number; total: number; running: boolean; day: string | null } | null;
}

export interface JournalPage {
  mode: Mode;
  label: string;
  rows: JournalRow[];
  days: string[];
  underlyings: string[];
  /** O22, by position ID. */
  replays: Record<string, Replay>;
  /** Newest day first. */
  summaries: { day: string; plain: string; ai: string | null }[];
}
export interface AiInfo {
  keySet: boolean;
  used: number;
  ceiling: number;
  models: { id: string; name: string }[];
  problem: string | null;
}
export type ModeResults = Results & {
  splits: Splits;
  /** Every closed trade in closing order, one for each point of the curve. */
  list: { ts: number; symbol: string; reason: string; net: number; note: string | null; booked: { leftAlone: number | null } | null; set: string | null }[];
  /** The figures of each set on its own (D86). Only when a trade was made with the tuned values. */
  sets?: { default: Results; tuned: Results };
  /** The figures of each named strategy that has a closed trade (D103). */
  named?: { name: string; results: Results }[];
};
/** O12. Never for REPLAY. */
export interface Sure {
  all: HowSure | null;
  options: HowSure | null;
  stocks: HowSure | null;
}
export interface ResultsPage {
  paper: ModeResults & { sure: Sure };
  live: ModeResults & { sure: Sure };
  replay: ModeResults;
}

/** O16. Which rules a run used. */
export type HistoryRunId = 'default' | 'tuned' | 'both';
export interface HistoryTrade {
  openedAt: number;
  closedAt: number;
  symbol: string;
  underlying: string;
  kind: 'STOCK' | 'OPTION';
  side: Side;
  set: 'default' | 'tuned';
  qty: number;
  entry: number;
  exit: number;
  net: number;
  reason: string;
  note: string | null;
}
export type HistoryRun = Omit<Results, 'curve'> & {
  id: HistoryRunId;
  kinds: Part[];
  /** One for every market day, also one without a trade. */
  days: { day: string; trades: number; net: number }[];
  /** In closing order. */
  list: HistoryTrade[];
};
export interface HistoryResult {
  ranAt: number;
  days: string[];
  /** Without "tuned" and "both" when the tuned values cannot be used. */
  runs: HistoryRun[];
  /** Index signals without a saved option price: not traded, and never estimated. */
  noPrice: { underlying: string; day: string; signals: number }[];
  /** Names with a missing candle that day, so at least one check was not made. */
  notChecked: { underlying: string; day: string }[];
  used: HistoryUsed;
  tookMs: number;
}
/** The settings a run was made with. */
export interface HistoryUsed {
  watchlist: { indices: string[]; stocks: string[] };
  sets: { name: 'default' | 'tuned'; signal: SignalConfig; limits: Limits }[];
  tests: PaperTests;
  profitCheck: boolean;
  halfSpreadPct: { stocks: number; options: number };
  /** O23. Left out while it is off, so a result from before it existed still counts as made with these settings. */
  riskRoom?: true;
}
export interface HistoryPage {
  /** WAITING: asked for while the market is open. */
  state: 'IDLE' | 'WAITING' | 'SAVING' | 'RUNNING';
  result: HistoryResult | null;
  /** The settings are not the ones of this result any more. */
  changed: boolean;
  /** Why the last try gave nothing new, and what to do. */
  problem: string | null;
  loggedIn: boolean;
  /** What PAPER really did on the same days. Only days with a closed trade. */
  real: { day: string; trades: number; net: number }[];
}

/** O16 point 10: a longer run made by scripts/play-history.ts. Each run lists only its newest trades. */
export interface HistoryLongPage {
  result: HistoryResult | null;
  changed: boolean;
  /** Why the file could not be shown. */
  problem: string | null;
}

export interface FileStatus {
  ok: boolean;
  text: string;
  missing: string[];
}
export interface ConnectState {
  kite: { configured: boolean; loggedIn: boolean; userMasked: string | null; expiresAt: number | null; text: string };
  staticIp: { recorded: string; ok: boolean | null; text: string };
  charges: FileStatus;
  holidays: FileStatus;
  feed: { ok: boolean | null; text: string; stopped: string[] };
  /** The daily copy of the journal and results (D58). */
  backup: FileStatus;
}
/** O7, for the live switch screen. */
export interface LiveInfo {
  on: boolean;
  checks: LiveCheck[];
  /** Everything but the phrase is done. */
  ready: boolean;
  phrase: string;
  /** Open PAPER trades, which have to close before LIVE starts (D94). */
  paperOpen: number;
}
export interface ModeAnswer {
  ok: boolean;
  why?: string;
}
