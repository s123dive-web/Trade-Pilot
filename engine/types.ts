import type { ChargesFile } from '../core/costs.ts';
import type { NamedRules } from '../core/named.ts';
import type { GateId, GateResult } from '../core/gates.ts';
import type { DayStatus } from '../core/time.ts';
import type { CircuitLimits, Direction, ExecutionConfig, GateConfig, Instrument, Limits, Mode, PaperTests, Quote, ResultsToday, Side, SignalConfig } from '../core/types.ts';
import type { OrderStatus, OrderType } from '../brokers/types.ts';

export const AGENTS = ['SCANNER', 'RISK', 'SIZER', 'EXECUTOR', 'LOGGER', 'EQUITY', 'EXPLAINER'] as const;
export type Agent = (typeof AGENTS)[number];
export type AgentState = 'idle' | 'ok' | 'blocked' | 'working' | 'off';
export interface AgentStatus {
  state: AgentState;
  text: string;
  ts: number | null;
}

/** UNRESOLVED: LIVE only. The broker closed it on an earlier day and the price is not known here, so it has no result. */
export type PositionState = 'ENTRY_PENDING' | 'OPEN' | 'EXITING' | 'CLOSED' | 'NOT_FILLED' | 'UNRESOLVED';
export type ExitReason = 'STOP' | 'TARGET' | 'OPPOSITE_SIGNAL' | 'VWAP' | 'PROFIT_CHECK' | 'TIME' | 'DAILY_LOSS' | 'LOSS_LIMIT' | 'KILL' | 'NO_STOP_ORDER' | 'OUTSIDE' | 'SWITCH';

export interface Position {
  id: string;
  mode: Mode;
  day: string;
  instrument: Instrument;
  underlying: string;
  direction: Direction;
  side: Side;
  state: PositionState;
  plannedQty: number;
  filledQty: number;
  exitedQty: number;
  entryPaise: number;
  exitPaise: number | null;
  stopPaise: number;
  /** null: it has none (D105). */
  targetPaise: number | null;
  stopPct: number;
  targetPct: number;
  /** The entry rules this trade was made with (rulesOf). Missing on trades from before 28 Dec 2026 (D56). */
  rules?: string;
  /** D103: it ends when the index reaches one of these. stopPaise and targetPaise then stand this many paise from the entry. */
  byIndex?: { index: Instrument; stop: number; target: number | null; trail?: number; away: { stop: number; target: number | null } };
  /** Made by a named strategy (O17), so the rules of another set never close it. */
  named?: true;
  /** The PAPER test it was opened under, for as long as it lives (O13). Missing: none. */
  test?: string;
  /** O15: the hourly profit check looks at it, for as long as it lives. Missing: it does not. */
  profitCheck?: true;
  /** What the hourly profit check saw when it closed this trade. */
  exitNote?: string;
  createdAt: number;
  openedAt: number | null;
  closedAt: number | null;
  exitReason: ExitReason | null;
  gross: number | null;
  charges: number | null;
  net: number | null;
}

export type Purpose = 'ENTRY' | 'STOP' | 'EXIT';
/** INTENT: stored, and the broker has not confirmed it. Resolved by tag, never by resending. */
export type SendState = 'INTENT' | 'SENT' | 'FAILED';

export interface OrderRecord {
  tag: string;
  positionId: string;
  mode: Mode;
  purpose: Purpose;
  sendState: SendState;
  orderId: string | null;
  side: Side;
  qty: number;
  type: OrderType;
  limitPaise: number | null;
  triggerPaise: number | null;
  status: OrderStatus | null;
  filled: number;
  avgPaise: number;
  createdAt: number;
  /** FAILED for a passing reason (429, no login), so it says nothing about the order itself. */
  passing?: boolean;
  /** When a request ended without a clear answer. The tag lookup waits from here. */
  unsureAt?: number;
  triggeredAt: number | null;
  cancelAskedAt: number | null;
}

export type JournalKind = 'TAKEN' | 'SKIPPED' | 'NOT_FILLED' | 'EXITED' | 'SYSTEM';

export interface JournalRow {
  id: number;
  mode: Mode;
  ts: number;
  day: string;
  kind: JournalKind;
  underlying: string | null;
  symbol: string | null;
  signal: Direction | null;
  /** Gate ID, PAUSE, SIZE, CONTRACT, ORDER or an exit reason. */
  code: string | null;
  reason: string;
  indicators: { emaFast: number | null; emaSlow: number | null; rsi: number | null; adx: number | null; vwap: number | null; close: number } | null;
  gates: GateResult[] | null;
  qty: number | null;
  entry: number | null;
  stop: number | null;
  target: number | null;
  exit: number | null;
  gross: number | null;
  charges: number | null;
  net: number | null;
  positionId: string | null;
  aiText: string | null;
}
export type NewJournalRow = Pick<JournalRow, 'mode' | 'ts' | 'day' | 'kind' | 'reason'> & Partial<Omit<JournalRow, 'id'>>;

export interface FeedEvent {
  id: number;
  mode: Mode;
  ts: number;
  agent: Agent;
  text: string;
}

/** Everything the engine needs to keep. server/db.ts implements it on SQLite. */
export interface Store {
  getKv<T>(key: string): T | null;
  setKv(key: string, value: unknown): void;
  delKv(key: string): void;
  addJournal(row: NewJournalRow): JournalRow;
  updateJournal(id: number, patch: Partial<Pick<JournalRow, 'entry' | 'stop' | 'target' | 'qty' | 'aiText'>>): void;
  journalForPosition(positionId: string, kind: JournalKind): JournalRow | null;
  addEvent(e: Omit<FeedEvent, 'id'>): FeedEvent;
  savePosition(p: Position): void;
  positions(mode: Mode, day?: string): Position[];
  livePositions(mode: Mode): Position[];
  /** Net result in paise of finished trades, from a trading day or a moment of closing on. */
  realised(mode: Mode, from?: { day?: string; closedAt?: number }): number;
  saveOrder(o: OrderRecord): void;
  ordersFor(positionId: string): OrderRecord[];
}

/** O5: one thing the app and the broker do not agree on. */
export interface Mismatch {
  what: string;
  app: string;
  broker: string;
}

/** Prices and contracts. Reads only. */
export interface MarketData {
  quote(instrumentId: string): Quote | null;
  /** Subscribes if needed and waits a short time for a first tick. */
  ensureQuote(instrument: Instrument): Promise<Quote | null>;
  options(): Instrument[];
  /** D105: what has been traded today, by instrument ID. Left out or null: not known. */
  volumes?(instruments: Instrument[]): Promise<ReadonlyMap<string, number> | null>;
  /** G11: a stock's circuit limits for today, or null when they are not known. */
  circuit(instrument: Instrument): Promise<CircuitLimits | null>;
  /** T3 (O21): whether this stock reports results today. Left out: not known. */
  resultsToday?(symbol: string): ResultsToday;
}

export interface Watch {
  underlying: string;
  kind: 'STOCK' | 'INDEX';
  instrument: Instrument;
}

export interface EngineConfig {
  signal: SignalConfig;
  gates: GateConfig;
  execution: ExecutionConfig;
  limits: Limits;
  charges: ChargesFile;
  /** O13. The engine looks at them in PAPER only (S11). */
  tests?: PaperTests;
  /** O15: whether trades opened now get the hourly profit check. Never in REPLAY. */
  profitCheck?: boolean;
  /** O23: G12 is checked. Left out: it is not. */
  riskRoom?: boolean;
  /** The sets of rules in use, in this order: two side by side (D78, PAPER only) or a named strategy beside another set (D103). Left out: `signal` and `limits` are the only set. */
  sets?: RuleSet[];
  /** D99: the most the exchange takes in one order, in units, by index. Left out in REPLAY and for past days: not checked. */
  orderMax?: Record<string, number>;
}

/** Entry rules with their stop-loss and target. Capital, counts and loss limits are the same in every set. */
export interface RuleSet {
  name: string;
  signal: SignalConfig;
  limits: Limits;
  /** D103: a named strategy. It trades by these rules, not by `signal`. */
  named?: NamedRules;
  /** The only set besides named ones: its texts are the same as without them. */
  quiet?: true;
}

export interface EngineStatus {
  sessionValid: boolean;
  dayStatus: DayStatus;
  /** Why no new trade may start, or null: the live gate in LIVE, and in PAPER only while the app moves to LIVE. */
  blocked?: () => string | null;
  /** LIVE: why a named strategy may not trade yet, or null (D103). */
  strategyBlocked?: (name: string) => string | null;
  /** LIVE: true while index options may not be traded (D93). */
  stocksOnly?: () => boolean;
}

export type { GateId, GateResult };
