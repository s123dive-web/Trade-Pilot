// The pipeline: Scanner, Risk Check, Sizer, Executor, Logger, Equity. All work runs one job at a time.
import { randomUUID } from 'node:crypto';
import { computeCharges } from '../core/costs.ts';
import { insurers, pickInsured, pickOption, type ContractPick } from '../core/contracts.ts';
import { lossFloor, runGates, tooWide, type GateInput } from '../core/gates.ts';
import { rulesOf } from '../core/live-gate.ts';
import { formatRupees, toPaise } from '../core/money.ts';
import { daysBefore, openingBreak, openingMissed, openingText } from '../core/day-break.ts';
import { checkNamed, covers, namedText, type NamedCheck, riskPct } from '../core/named.ts';
import { levelsText, reached, trailed } from '../core/opening-range.ts';
import { inPause, leavesVwap, markFor, pauseText, RESULTS_UNKNOWN, resultsText } from '../core/paper-tests.ts';
import { jumpText, priceJump } from '../core/price-jump.ts';
import { dueHour, inWords, isWeak, oldEnough, profitIsEnough, WAIT_MS, weakestFew, weakness } from '../core/profit-check.ts';
import { riskAtStop } from '../core/risk-room.ts';
import { exitedText, signalText, skippedText, takenText } from '../core/reasons.ts';
import { accountRefused } from '../core/refusal.ts';
import { scan, type ScanRow } from '../core/signals.ts';
import { entrySide, exitLevels, opposite, pointLevels, sizePosition, stopPct, targetPct, usableLevels } from '../core/sizing.ts';
import { CANDLE_MS, candleClose, fromIst, inEntryWindow, istDate, istTime, isSquareOffTime, weekStart } from '../core/time.ts';
import type { Candle, Direction, Mode, PaperTests, Quote, TradeKind } from '../core/types.ts';
import { isTerminal, type Broker } from '../brokers/types.ts';
import { Executor, isOpenOrder, limitThrough } from './executor.ts';
import { OrderGuard } from './order-guard.ts';
import { fillsOf, isLive, moveTo, pnlOf } from './position.ts';
import { AGENTS, type Agent, type AgentState, type AgentStatus, type EngineConfig, type EngineStatus, type ExitReason, type JournalRow, type MarketData, type Mismatch, type NewJournalRow, type OrderRecord, type Position, type RuleSet, type Store, type Watch } from './types.ts';

export const KILL_KEY = 'kill';
/** The day on which the broker refused a trade because of the account itself (D95). */
export const ACCOUNT_REFUSED_KEY = 'account-refused:LIVE';
/** The last day on which this strategy had its signal on this stock (D109). Shared by PAPER and LIVE, as the used candles are. */
export const openingKey = (id: string, underlying: string): string => `opening-done:${id}:${underlying}`;
/** Why a break at the open was not acted on yet, and the day its first candle was looked at. */
const waitKey = (id: string, underlying: string): string => `opening-wait:${id}:${underlying}`;
const missedKey = (id: string, underlying: string): string => `opening-missed:${id}:${underlying}`;
export interface KillState {
  on: boolean;
  why: string;
  ts: number;
}

/** When the owner last changed the capital of a mode. Results from then on count towards the size of a trade (D10). */
export const capitalSinceKey = (mode: Mode): string => `capital-since:${mode}`;

/** G3. The weekly and total limits exist only in LIVE (D57). */
export type LossId = 'DAY' | 'WEEK' | 'TOTAL';
interface LossStop {
  id: LossId;
  key: string;
  floor: number;
  net: () => number;
  /** "the weekly loss limit of 8%" */
  name: string;
  until: string;
}

/** O5: how often LIVE is compared with the broker, and how soon again when something does not match. */
const RECONCILE_MS = 60_000;
const RECHECK_MS = 1_000;
const MISMATCH_RECHECK_MS = 10_000;
/** Kite's lists can be a moment apart, so the banner waits for the same answer this many times. Entries are blocked from the first. */
const CONFIRM = 3;
const RECONCILE_STALE_MS = 3 * RECONCILE_MS;
/** A longer pause than this between timer calls means the comparison was not running, so it starts waiting afresh. */
const TIMER_GAP_MS = 10_000;
/** D109: how long before the end of the opening it stops waiting for a better price. */
const LAST_LOOK_MS = 5_000;
const OUR_TAG = /^TP[0-9a-f]{18}$/;

/** What the trades of this set are marked with. */
const rulesOfSet = (s: RuleSet): string => (s.named ? namedText(s.named) : rulesOf(s.signal));
/** Made by a named strategy. It has its own ends, so the rules of another set never close it. */
const isNamed = (p: Position): boolean => p.named === true || p.byIndex !== undefined;

const signedOpen = (p: Position): number => (p.side === 'BUY' ? 1 : -1) * (p.filledQty - p.exitedQty);

/** Runs every job in order, also after one has failed, and then reports the first failure. */
async function all(jobs: (() => Promise<unknown>)[]): Promise<void> {
  const failed: unknown[] = [];
  for (const job of jobs) await job().catch((err: unknown) => failed.push(err));
  if (failed.length > 0) throw failed[0];
}

export interface EngineDeps {
  mode: Mode;
  store: Store;
  broker: Broker;
  /** Set for simulated brokers: ticks also drive their order book. */
  simTick?: (instrumentId: string, q: Quote) => void;
  market: MarketData;
  now: () => number;
  /** Never goes back. Left out where the clock is simulated. */
  steady?: () => number;
  sleep: (ms: number) => Promise<void>;
  cfg: () => EngineConfig;
  status: () => EngineStatus;
  onChange?: () => void;
  onJournal?: (row: JournalRow) => void;
  onError?: (where: string, err: unknown) => void;
}

export class Engine {
  readonly mode: Mode;
  private readonly d: EngineDeps;
  private readonly executor: Executor;
  private readonly guard: OrderGuard;
  private queue: Promise<unknown> = Promise.resolve();
  private readonly agents = Object.fromEntries(AGENTS.map((a) => [a, { state: 'idle', text: 'Waiting', ts: null }])) as Record<Agent, AgentStatus>;
  /** Latest mark price per instrument, for open P&L. */
  private readonly marks = new Map<string, number>();
  private readonly check = { next: 0, lastOk: null as number | null, count: 0, diffs: [] as Mismatch[], timer: -Infinity, since: 0 };
  /** O15: the candles of the last check of each watched name. */
  private readonly latest = new Map<string, Candle[]>();
  /** Instruments with a tick job in the queue, and whether a timer or nudge job is. LIVE only: a slow broker must not build up a pile of jobs. */
  private readonly ticking = new Set<string>();
  private readonly pending = { timer: false, nudge: false };

  constructor(d: EngineDeps) {
    this.d = d;
    this.mode = d.mode;
    const trip = (why: string): void => this.trip(why);
    this.guard = new OrderGuard({ mode: d.mode, store: d.store, now: d.now, steady: d.steady ?? d.now, sleep: d.sleep, cfg: () => d.cfg().execution, trip });
    this.executor = new Executor({
      store: d.store, broker: d.broker, guard: this.guard, now: d.now, quote: (id) => d.market.quote(id), cfg: d.cfg,
      isKilled: () => this.kill().on, trip, ...(d.mode === 'LIVE' ? { held: (p: Position) => this.held(p).catch(() => null), onRefused: (text: string) => this.refused(text) } : {}), onUpdate: (p, what, text) => this.onPosition(p, what, text),
    });
  }

  // ---- entry points: each one is queued ----

  /**
   * Restart (O6): rebuild from the store and the broker, and make sure every open position has a stop-loss order.
   * In LIVE no trade can start until the first full comparison with the broker has passed (O5).
   */
  recover(): Promise<void> {
    if (!this.canReachBroker()) return Promise.resolve();
    return this.run('recover', async () => {
      const live = this.live();
      await this.advanceAll(live);
      if (live.length > 0) this.say('EXECUTOR', 'ok', `Restarted. Checked ${live.length} open position${live.length === 1 ? '' : 's'} and the stop-loss orders.`);
      if (this.kill().on) await this.flatten('KILL');
      if (this.mode === 'LIVE') await this.reconcile();
    });
  }

  onTick(instrumentId: string, q: Quote): Promise<void> {
    this.marks.set(instrumentId, q.ltp);
    this.d.simTick?.(instrumentId, q);
    if (!this.live().some((p) => p.instrument.id === instrumentId || p.byIndex?.index.id === instrumentId) || !this.canReachBroker()) return Promise.resolve();
    if (this.mode === 'LIVE') {
      if (this.ticking.has(instrumentId)) return Promise.resolve();
      this.ticking.add(instrumentId);
    }
    return this.run('tick', async () => {
      this.ticking.delete(instrumentId);
      // The newest price, because ticks that came while this job waited were not queued.
      const ltp = this.marks.get(instrumentId) ?? q.ltp;
      for (const p of this.live().filter((x) => x.byIndex?.index.id === instrumentId && x.state === 'OPEN')) {
        const end = reached(p.byIndex!, p.direction, ltp);
        const stop = trailed(p.byIndex!, p.direction, ltp);
        if (end) await this.advance(this.executor.requestExit(p, end));
        else if (stop !== p.byIndex!.stop) this.d.store.savePosition({ ...p, byIndex: { ...p.byIndex!, stop } });
      }
      for (const p of this.live().filter((x) => x.instrument.id === instrumentId)) {
        const hit = p.state === 'OPEN' && p.targetPaise !== null && (p.side === 'BUY' ? ltp >= p.targetPaise : ltp <= p.targetPaise);
        await this.advance(hit ? this.executor.requestExit(p, 'TARGET') : p);
      }
      await this.checkLosses();
    });
  }

  onTimer(): Promise<void> {
    const now = this.d.now();
    if (now - this.check.timer > TIMER_GAP_MS || !this.canReachBroker()) this.check.since = now;
    this.check.timer = now;
    const due = this.mode === 'LIVE' && this.d.now() >= this.check.next;
    if ((!due && this.live().length === 0) || !this.canReachBroker()) return Promise.resolve();
    if (this.mode === 'LIVE') {
      if (this.pending.timer) return Promise.resolve();
      this.pending.timer = true;
    }
    return this.run('timer', async () => {
      this.pending.timer = false;
      await all([
        async () => (this.kill().on ? this.flatten('KILL') : undefined),
        async () => (isSquareOffTime(this.d.now(), this.d.cfg().signal.square_off) ? this.flatten('TIME') : undefined),
        () => this.advanceAll(this.live()),
        () => this.checkLosses(),
        () => this.bookProfits(),
        async () => (due ? this.reconcile() : undefined),
      ]);
    });
  }

  /** LIVE: the broker says an order changed. What changed is read from the broker itself, never from the message. */
  nudge(): Promise<void> {
    if (this.pending.nudge || !this.canReachBroker()) return Promise.resolve();
    this.pending.nudge = true;
    return this.run('nudge', async () => {
      this.pending.nudge = false;
      this.check.next = 0; // it may be an order the app did not place, so compare everything at the next second
      await this.advanceAll(this.live());
    });
  }

  /**
   * candles: completed candles, oldest first. Only the last one can raise a signal.
   * long: the same with more days before them, for a named strategy that asks for more.
   */
  onCandles(watch: Watch, candles: Candle[], long = candles): Promise<void> {
    return this.run('candles', async () => {
      this.latest.set(watch.underlying, candles);
      // A fault in one set must not keep the other from its check (D48).
      await all(this.sets().map((set) => () => this.check15(watch, candles, set, long)));
    });
  }
  /** The 15-minute check of one set of rules. */
  private async check15(watch: Watch, candles: Candle[], set: RuleSet | null, long: Candle[]): Promise<void> {
    if (set?.named?.kind === 'day-break') return this.afterOpening(watch, long, set);
    if (set?.named) return covers(set.named, watch) ? this.checkOwn(watch, candles, set, checkNamed(long, set.named, watch.underlying)) : undefined;
    const row = scan(candles, watch.kind === 'STOCK', (set ?? this.d.cfg()).signal).at(-1);
    if (!row) return;
    const at = istTime(row.ts);
    const by = set && !set.quiet ? `, ${set.name} rules` : '';
    if (row.signal === 'NONE') {
      const warm = row.adx === null || row.emaSlow === null ? 'warming up, not enough candles yet' : 'no signal';
      this.agent('SCANNER', 'ok', `${watch.underlying} ${at} candle${by}: ${warm}`);
      await this.leaveVwap(watch, row);
      this.d.onChange?.();
      return;
    }
    this.say('SCANNER', 'ok', `${watch.underlying} ${at} candle${by}: ${row.signal} signal`);
    for (const p of this.live()) {
      if (p.underlying === watch.underlying && p.direction !== row.signal && this.owns(set, p)) await this.advance(this.executor.requestExit(p, 'OPPOSITE_SIGNAL'));
    }
    await this.leaveVwap(watch, row);
    await this.decide(watch, row.signal, {
      ts: row.ts, text: signalText(row.signal, row, watch.kind === 'STOCK'),
      indicators: { emaFast: row.emaFast, emaSlow: row.emaSlow, rsi: row.rsi, adx: row.adx, vwap: watch.kind === 'STOCK' ? row.vwap : null, close: row.close },
    }, set, candles);
  }

  /**
   * D109: looks at the live price of a stock while the market opens, for a named strategy that goes by the days before.
   * Called every second. before: whole candles of earlier days, oldest first, none of today.
   */
  onOpening(watch: Watch, before: Candle[]): void {
    const now = this.d.now();
    const day = istDate(now);
    for (const set of this.sets()) {
      const r = set?.named;
      if (!set || r?.kind !== 'day-break' || !covers(r, watch) || !inEntryWindow(now, r.entry_from, r.entry_to)) continue;
      const key = openingKey(r.id, watch.underlying);
      if (this.d.store.getKv<string>(key) === day) continue;
      const q = this.d.market.quote(watch.instrument.id);
      // A price from before the open, or an old one, is not a price of this opening.
      if (!q || q.ts < fromIst(day, r.entry_from) || now - q.ts >= this.d.cfg().gates.max_tick_age_seconds * 1000) continue;
      const b = daysBefore(before, r, day);
      const signal = openingBreak(b, q.ltp);
      if (signal === 'NONE') continue;
      // In the first seconds bid and ask can be far apart. It waits for them, and near the end G6 says no and why.
      const most = this.d.cfg().gates.max_spread_pct_stocks;
      if (tooWide(q, most) && inEntryWindow(now + LAST_LOOK_MS, r.entry_from, r.entry_to)) {
        if (this.d.store.getKv<{ day: string }>(waitKey(r.id, watch.underlying))?.day !== day) {
          const why = `at ${istTime(now)} ${q.bid && q.ask ? `bid ${formatRupees(q.bid)} and ask ${formatRupees(q.ask)} were more than ${most}% apart` : 'there was no bid or no ask'}`;
          this.d.store.setKv(waitKey(r.id, watch.underlying), { day, why });
          this.say('SCANNER', 'ok', `${watch.underlying}, ${set.name} rules: ${signal} break at ${formatRupees(q.ltp)}, but ${why}. It waits for them to come closer`);
        }
        continue;
      }
      // Written before anything is sent, so a crash can never act on it twice. One signal a day for each stock.
      this.d.store.setKv(key, day);
      const text = openingText(b, r, watch.underlying, q.ltp);
      const first: Candle = { ts: fromIst(day, r.entry_from), open: q.ltp, high: q.ltp, low: q.ltp, close: q.ltp, volume: 0 };
      void this.run('opening', async () => {
        this.say('SCANNER', 'ok', `${watch.underlying} at ${istTime(now)}, ${set.name} rules: ${signal} signal`);
        // The price goes along as a candle, so a split-up overnight shows as a jump.
        await this.decide(watch, signal, { ts: first.ts, at: now, text, indicators: null }, set, [...before, first]);
      });
    }
  }

  /** One line a day for a stock that was past its level at the open and still gave no signal, so nobody has to guess why. It never trades. */
  private afterOpening(watch: Watch, candles: Candle[], set: RuleSet): Promise<void> | undefined {
    const r = set.named;
    const last = candles.at(-1);
    if (r?.kind !== 'day-break' || !last || !covers(r, watch)) return;
    const day = istDate(last.ts);
    const { store } = this.d;
    if (store.getKv<string>(openingKey(r.id, watch.underlying)) === day || store.getKv<string>(missedKey(r.id, watch.underlying)) === day) return;
    // The first candle does not change any more, so one look a day is enough.
    store.setKv(missedKey(r.id, watch.underlying), day);
    const missed = openingMissed(candles, r, day, watch.underlying);
    if (!missed) return;
    const wait = store.getKv<{ day: string; why: string }>(waitKey(r.id, watch.underlying));
    this.say('SCANNER', 'ok', `${missed}: ${wait?.day === day ? `${wait.why}, and the price did not stay past it with a closer bid and ask` : 'the app saw no fresh live price past it. It looks once a second'}`);
  }

  /** O17: the same check for a named strategy. It looks at the names it covers and at nothing else. */
  private async checkOwn(watch: Watch, candles: Candle[], set: RuleSet, b: NamedCheck): Promise<void> {
    const last = candles.at(-1);
    if (!last) return;
    for (const p of this.live().filter((x) => x.underlying === watch.underlying && isNamed(x) && this.owns(set, x))) {
      const now = b.follow(p.direction);
      if (now === 'CLOSE') await this.advance(this.executor.requestExit(p, 'OPPOSITE_SIGNAL'));
      else if (now && p.byIndex) this.d.store.savePosition({ ...p, byIndex: { ...p.byIndex, stop: now.stop } });
    }
    const text = `${watch.underlying} ${istTime(last.ts)} candle, ${set.name} rules: ${b.signal === 'NONE' ? 'no signal' : `${b.signal} signal`}`;
    if (b.signal === 'NONE') {
      this.agent('SCANNER', 'ok', text);
      this.d.onChange?.();
      return;
    }
    this.say('SCANNER', 'ok', text);
    await this.decide(watch, b.signal, { ts: last.ts, text: b.text, indicators: null }, set, candles, b);
  }

  /** One null while a single set is in use. REPLAY has none. */
  private sets(): (RuleSet | null)[] {
    const sets = this.mode === 'REPLAY' ? undefined : this.d.cfg().sets;
    return sets && sets.length > 0 ? sets : [null];
  }
  /** Whether a trade belongs to this set. One made with rules of no set goes with the default set, or the only one, so an opposite signal can still close it. */
  private owns(set: RuleSet | null, p: Position): boolean {
    // A trade of a named strategy that is off now is nobody's: its stop-loss, target and 15:10 end it.
    if (!set) return !isNamed(p);
    const sets = this.sets().filter((s) => s !== null);
    if (isNamed(p)) return set.named !== undefined && rulesOfSet(set) === p.rules;
    const own = sets.filter((s) => !s.named);
    // By name: the app builds the sets anew each time it is asked for them.
    return (own.find((s) => rulesOfSet(s) === p.rules) ?? own.find((s) => s.name === 'default') ?? own[0])?.name === set.name;
  }

  setKill(on: boolean, why: string): Promise<void> {
    if (on) {
      this.trip(why);
      return this.idle();
    }
    return this.run('kill off', async () => {
      if (!this.kill().on) return;
      this.d.store.setKv(KILL_KEY, { on: false, why, ts: this.d.now() } satisfies KillState);
      this.system('EXECUTOR', 'ok', `Kill switch turned off: ${why}. New entries are allowed again.`, 'KILL');
    });
  }

  /** PAPER only (D94): closes every trade at the next price, because the app moves to LIVE. */
  closeForSwitch(): Promise<void> {
    if (this.mode !== 'PAPER') return Promise.resolve();
    return this.run('close for LIVE', () => this.flatten('SWITCH'));
  }

  /** Resolves when everything queued so far is done. */
  async idle(): Promise<void> {
    let seen;
    do {
      seen = this.queue;
      await seen;
    } while (seen !== this.queue);
  }

  // ---- reads ----

  kill(): KillState {
    return this.d.store.getKv<KillState>(KILL_KEY) ?? { on: false, why: '', ts: 0 };
  }
  /** O5: what does not match, once it has been seen several times in a row. */
  mismatches(): Mismatch[] {
    return this.check.count >= CONFIRM ? structuredClone(this.check.diffs) : [];
  }
  /** D95: LIVE opens nothing more today. */
  accountRefused(): boolean {
    return this.mode === 'LIVE' && this.d.store.getKv<string>(ACCOUNT_REFUSED_KEY) === istDate(this.d.now());
  }
  /** LIVE: no comparison with the broker has worked for 3 minutes, so no new trade starts. */
  notCompared(): boolean {
    return this.mode === 'LIVE' && this.canReachBroker() && this.d.now() - Math.max(this.check.lastOk ?? 0, this.check.since) >= RECONCILE_STALE_MS;
  }
  agentStatus(): Record<Agent, AgentStatus> {
    return structuredClone(this.agents);
  }
  setAgent(agent: Agent, state: AgentState, text: string): void {
    this.agent(agent, state, text);
  }
  live(): Position[] {
    return this.d.store.livePositions(this.mode);
  }
  /** Net of charges, as if closed at the last price. */
  openPnl(p: Position): { gross: number; charges: number; net: number } {
    const fills = fillsOf(this.d.store.ordersFor(p.id));
    return pnlOf(p, fills, this.marks.get(p.instrument.id) ?? p.entryPaise, this.d.cfg().charges);
  }
  dayPnl(day: string): number {
    return this.d.store.positions(this.mode, day).reduce((sum, p) => sum + (isLive(p) ? this.openPnl(p).net : (p.net ?? 0)), 0);
  }
  /** O23: what is closed today, and what the open trades lose at their stop-losses, whichever strategy made them. */
  private roomUsed(today: Position[], live: Position[]): { realised: number; openRisk: number } {
    // An order that waits for its fill can still become a whole trade (D119).
    const qty = (p: Position) => (p.state === 'ENTRY_PENDING' ? p.plannedQty : p.filledQty);
    return { realised: today.reduce((n, p) => n + (isLive(p) ? 0 : (p.net ?? 0)), 0), openRisk: live.reduce((n, p) => n + riskAtStop({ ...p, qty: qty(p) }), 0) };
  }
  orderRequestsToday(): number {
    return this.guard.countToday();
  }

  // ---- PAPER tests (O13) ----

  /** S11: in REPLAY and LIVE there are none, whatever the settings say. */
  private tests(): PaperTests | undefined {
    return this.mode === 'PAPER' ? this.d.cfg().tests : undefined;
  }
  /** T3: one line a day. */
  private resultsUnknown(): void {
    const [key, day] = ['results-unknown', istDate(this.d.now())];
    if (this.d.store.getKv<string>(key) === day) return;
    this.d.store.setKv(key, day);
    this.say('RISK', 'ok', RESULTS_UNKNOWN);
  }
  /** T2. It goes by the mark on the trade, so switching the test off does not change a trade that is open. */
  private async leaveVwap(watch: Watch, row: ScanRow): Promise<void> {
    if (this.mode !== 'PAPER' || watch.kind !== 'STOCK') return;
    for (const p of this.live()) {
      // The candle that raised the entry had closed before the trade was made.
      if (p.instrument.id !== watch.instrument.id || p.createdAt >= candleClose(row.ts)) continue;
      if (leavesVwap({ kind: 'STOCK', test: p.test, direction: p.direction }, row.close / 100, row.vwap)) await this.advance(this.executor.requestExit(p, 'VWAP'));
    }
  }

  // ---- hourly profit check (O15) ----

  /** Once for each full hour, as soon as every trade it looks at has its candle and a fresh price. */
  private async bookProfits(): Promise<void> {
    const now = this.d.now();
    const hour = this.mode === 'REPLAY' ? null : dueHour(now);
    const key = `profit-check:${this.mode}`;
    if (hour === null || this.kill().on || (this.d.store.getKv<number>(key) ?? 0) >= hour) return;
    const { gates, charges } = this.d.cfg();
    const open = this.live().filter((p) => p.profitCheck && p.state === 'OPEN' && p.day === istDate(now));
    const seen = open.filter((p) => oldEnough(p.openedAt, hour)).map((p) => {
      const candles = this.latest.get(p.underlying);
      const q = this.d.market.quote(p.instrument.id);
      return {
        p, candles: candles?.at(-1)?.ts === hour - CANDLE_MS ? candles : null,
        // What closing would really pay: the bid for shares held, the ask for shares sold.
        price: q && now - q.ts < gates.max_tick_age_seconds * 1000 ? (p.side === 'BUY' ? q.bid : q.ask) : null,
      };
    });
    if (seen.length === 0) return;
    const unknown = seen.filter((x) => !x.candles || !x.price);
    if (unknown.length > 0 && now < hour + WAIT_MS) return;
    // Written first, so a crash can never close a second third.
    this.d.store.setKv(key, hour);
    const weak = seen.flatMap(({ p, candles, price }) => {
      if (!candles || !price || !profitIsEnough(p, price, pnlOf(p, fillsOf(this.d.store.ordersFor(p.id)), price, charges).net)) return [];
      const w = weakness({ ...p, openedAt: p.openedAt! }, candles);
      return isWeak(w) ? [{ p, ...w }] : [];
    });
    const chosen = weakestFew(weak, open.length);
    const names = (list: { p: Position }[]) => list.map((x) => x.p.instrument.symbol).join(', ');
    const kept = weak.filter((x) => !chosen.includes(x));
    this.say('RISK', 'ok', [
      `Hourly profit check at ${istTime(hour)}: ${seen.length} trade${seen.length === 1 ? '' : 's'} looked at, ${chosen.length === 0 ? 'none' : chosen.length} closed`,
      ...chosen.map((x) => `${x.p.instrument.symbol}: ${inWords(x.signs)}`),
      ...(kept.length > 0 ? [`Also weak, but only a third may close at once: ${names(kept)}`] : []),
      ...(unknown.length > 0 ? [`Left alone, because a candle or a fresh price was missing: ${names(unknown)}`] : []),
    ].join('. '));
    await all(chosen.map((x) => () => this.advance(this.executor.requestExit({ ...x.p, exitNote: inWords(x.signs) }, 'PROFIT_CHECK'))));
  }

  // ---- pipeline ----

  private async decide(watch: Watch, direction: Direction, row: { ts: number; /** When the signal came, if not at the close of the candle. */ at?: number; text: string; indicators: JournalRow['indicators'] }, set: RuleSet | null, candles: Candle[], check?: NamedCheck): Promise<void> {
    const { gates, execution, charges, orderMax, riskRoom } = this.d.cfg();
    const { signal: s, limits } = set ?? this.d.cfg();
    const named = set?.named;
    const why = `${set && !set.quiet ? `By the ${set.name} rules. ` : ''}${row.text}`;
    const base = { underlying: watch.underlying, signal: direction, indicators: row.indicators };

    // The PAPER tests are about the other rules.
    const tests = named ? undefined : this.tests();
    if (tests && inPause(tests, candleClose(row.ts))) {
      const text = pauseText(tests);
      return this.skip({ ...base, code: 'PAUSE', reason: skippedText(why, 'the PAPER test', text) }, 'RISK', text);
    }
    // Asked once, so the mark on the trade says what was known when the signal came.
    const reports = tests?.results_skip_on && watch.kind === 'STOCK' ? (this.d.market.resultsToday?.(watch.underlying) ?? 'UNKNOWN') : null;
    if (reports === 'YES') {
      const text = resultsText(watch.underlying);
      return this.skip({ ...base, code: 'RESULTS', reason: skippedText(why, 'the PAPER test', text) }, 'RISK', text);
    }
    if (reports === 'UNKNOWN') this.resultsUnknown();
    const block = this.entryBlock();
    if (block) return this.skip({ ...base, code: block.code, reason: skippedText(why, block.code === 'LIVE' ? 'the live gate' : 'the broker check', block.why) }, 'RISK', block.why);

    const jump = watch.kind === 'STOCK' && this.mode !== 'REPLAY' ? priceJump(candles) : null;
    if (jump) {
      const text = jumpText(jump);
      return this.skip({ ...base, code: 'JUMP', reason: skippedText(why, 'the price check', text) }, 'RISK', text);
    }

    const notYet = named ? this.d.status().strategyBlocked?.(named.id) : null;
    if (notYet) return this.skip({ ...base, code: 'LIVE', reason: skippedText(why, 'the live gate', notYet) }, 'RISK', notYet);

    let instrument = watch.instrument;
    let byIndex: Position['byIndex'];
    if (watch.kind === 'INDEX' && this.d.status().stocksOnly?.()) {
      const text = 'LIVE trades stocks only until PAPER has made money with these rules';
      return this.skip({ ...base, code: 'LIVE', reason: skippedText(why, 'the live gate', text) }, 'RISK', text);
    }
    if (watch.kind === 'INDEX') {
      // An old index price could pick the wrong strike, so it must be as fresh as G9 asks.
      const q = await this.d.market.ensureQuote(watch.instrument);
      const spot = q && this.d.now() - q.ts < gates.max_tick_age_seconds * 1000 ? q.ltp : null;
      const pick = spot ? await this.contract(watch.underlying, direction, spot, named?.kind === 'jurik' ? named.strikes : null) : { ok: false as const, reason: `No fresh price for ${watch.underlying}` };
      if (!pick.ok) return this.skip({ ...base, code: 'CONTRACT', reason: skippedText(why, 'contract choice', pick.reason) }, 'RISK', pick.reason);
      instrument = pick.contract;
      // An option moves at most as far as its index, so the same distance on the option is the outer limit (D103).
      if (check) {
        const at = check.levels(spot!, direction);
        if (reached(at, direction, spot!) === 'STOP') {
          const text = `${watch.underlying} is already back at the price that would end the trade`;
          return this.skip({ ...base, code: 'LEVELS', reason: skippedText(why, 'the price levels', text) }, 'RISK', text);
        }
        byIndex = { index: watch.instrument, ...at, away: { stop: Math.abs(spot! - at.stop), target: at.target === null ? null : Math.abs(at.target - spot!) } };
      }
    }
    const capital = this.sizingCapital(toPaise(limits.capital_rupees));
    const kind: TradeKind = instrument.kind === 'OPTION' ? 'OPTION' : 'STOCK';
    const side = entrySide(kind, direction);
    const maxOrderQty = kind === 'OPTION' ? orderMax?.[watch.underlying] : undefined;
    if (kind === 'OPTION' && orderMax && maxOrderQty === undefined) {
      const text = `the most that ${watch.underlying} options allow in one order is not known`;
      return this.skip({ ...base, symbol: instrument.symbol, code: 'ORDER_MAX', reason: skippedText(why, 'the Sizer', text) }, 'SIZER', text);
    }
    // Asked first, because the broker can take seconds to answer and the price must be fresh after that.
    const marginAvailable = this.mode === 'LIVE' ? await this.d.broker.availableMargin().catch(() => null) : null;
    const circuit = kind === 'STOCK' && this.mode !== 'REPLAY' ? await this.d.market.circuit(instrument) : null;
    const quote = await this.d.market.ensureQuote(instrument);
    const price = quote ? (side === 'BUY' ? quote.ask : quote.bid) : null;
    // An option can cost less than the index is away from its stop. Its own order then stands at a tenth of its price (D105).
    if (byIndex && price && byIndex.away.target === null) byIndex.away.stop = Math.min(byIndex.away.stop, Math.floor(price * 0.9));
    // For a strategy in points these two only size the trade and are kept with it. applyFills() uses the points.
    const own = !price ? null : byIndex ? pointLevels(price, side, byIndex.away, instrument.tickPaise) : null;
    const slPct = named?.kind === 'day-break' ? named.stop_pct : byIndex && price ? (byIndex.away.stop / price) * 100 : stopPct(limits, kind);
    const tgPct = named?.kind === 'day-break' ? named.target_pct : byIndex && price ? ((byIndex.away.target ?? 0) / price) * 100 : targetPct(limits, kind);
    const levels = !price ? null : own ?? exitLevels(price, side, slPct, tgPct, instrument.tickPaise);
    // D1: Risk Check previews the size with the Sizer's own function, because G7 needs it.
    const size = price
      ? sizePosition({ capitalPaise: capital, riskPerTradePct: riskPct(named, limits.risk_per_trade_pct), maxPositionPct: limits.max_position_pct, stopLossPct: slPct, entryPaise: price, lotSize: instrument.lotSize, ...(maxOrderQty === undefined ? {} : { maxOrderQty }) })
      : null;
    const qty = size?.qty ?? 0;

    const now = this.d.now();
    const day = istDate(now);
    const today = this.d.store.positions(this.mode, day).filter((p) => p.state !== 'NOT_FILLED');
    const lastExit = Math.max(-Infinity, ...today.filter((p) => p.underlying === watch.underlying && p.closedAt !== null && (this.mode === 'LIVE' || this.owns(set, p))).map((p) => p.closedAt!));
    const live = this.live();
    // G4 counts every trade. G5 looks at the trades of this set only, or one set would block the other (D78).
    // In LIVE every trade counts: Zerodha keeps one quantity per contract, whichever rules asked for it (D103).
    const mine = (p: Position) => this.mode === 'LIVE' || this.owns(set, p);
    const ours = live.filter(mine);
    // Without a target G7 asks what a gain as large as the risk would bring (D105).
    const goal = levels && price ? (levels.target ?? 2 * price - levels.stop) : 0;
    const input: GateInput = {
      mode: this.mode, now, kind, direction, killOn: this.kill().on, ...this.d.status(),
      dayPnl: this.dayPnl(day), capitalPaise: toPaise(limits.capital_rupees), maxDailyLossPct: limits.max_daily_loss_pct, dayLossBreached: this.lossReached(day) === 'DAY', longLoss: this.longLoss(day),
      tradesToday: today.length, maxTradesPerDay: limits.max_trades_per_day, openPositions: live.length, maxOpenPositions: limits.max_open_positions,
      sameWayIndices: watch.kind === 'INDEX' ? ours.filter((p) => p.instrument.kind === 'OPTION' && p.underlying !== watch.underlying && p.direction === direction).map((p) => p.underlying) : [],
      busyOnUnderlying: ours.some((p) => p.underlying === watch.underlying), lastExitOnUnderlying: Number.isFinite(lastExit) ? lastExit : null,
      quote, qty,
      targetProfit: levels && price ? Math.abs(goal - price) * qty : 0,
      estimatedCharges: levels && price && qty > 0 ? computeCharges([{ side, qty, pricePaise: price }, { side: opposite(side), qty, pricePaise: goal }], kind, instrument.exchange, charges).total : 0,
      signalCloseTs: row.at ?? candleClose(row.ts), entryFrom: s.entry_from, entryTo: s.entry_to, squareOff: s.square_off,
      marginAvailable, orderValue: (price ?? 0) * qty, name: watch.underlying, circuit,
      ...(riskRoom && levels && price ? { riskRoom: { ...this.roomUsed(today, live), thisRisk: Math.abs(price - levels.stop) * qty } } : {}),
    };
    const { results, failed } = runGates(input, gates);
    const detail = { ...base, symbol: instrument.symbol, gates: results };
    if (failed) return this.skip({ ...detail, code: failed.id, reason: skippedText(why, `gate ${failed.id}`, failed.detail) }, 'RISK', `${failed.id}: ${failed.detail}`);
    if (levels && price && !usableLevels(price, levels)) {
      const text = own ? 'the option costs too little for a stop-loss as far away as this strategy wants' : 'the stop-loss or target percentage gives no usable price for this instrument. Change it in Settings';
      return this.skip({ ...detail, code: 'LEVELS', reason: skippedText(why, 'the price levels', text) }, 'RISK', text);
    }
    this.say('RISK', 'ok', `${instrument.symbol}: all gates passed${circuit ? `. Circuit limits today: ${formatRupees(circuit.lower)} to ${formatRupees(circuit.upper)}` : ''}`);
    if (qty === 0) return this.skip({ ...detail, code: 'SIZE', reason: skippedText(why, 'the Sizer', 'size below one lot') }, 'SIZER', 'size below one lot');
    this.say('SIZER', 'ok', `${instrument.symbol}: ${qty} (limited by ${{ RISK: 'risk per trade', CAP: 'position cap', ORDER: `the exchange's limit of ${maxOrderQty} in one order` }[size!.limitedBy]}${capital < toPaise(limits.capital_rupees) ? `, on the ${formatRupees(capital)} left after losses` : ''})`);

    const limit = limitThrough(side, quote!, execution.entry_limit_offset_pct, instrument.tickPaise)!;
    const mark = markFor(tests, kind, reports);
    const p: Position = {
      id: randomUUID(), mode: this.mode, day, instrument, underlying: watch.underlying, direction, side, state: 'ENTRY_PENDING',
      plannedQty: qty, filledQty: 0, exitedQty: 0, entryPaise: price!, exitPaise: null, stopPaise: levels!.stop, targetPaise: levels!.target,
      stopPct: slPct, targetPct: tgPct, rules: named ? namedText(named) : rulesOf(s), ...(byIndex ? { byIndex } : {}), ...(named ? { named: true as const } : {}), ...(mark ? { test: mark } : {}), ...(this.mode !== 'REPLAY' && kind === 'STOCK' && !named && this.d.cfg().profitCheck ? { profitCheck: true as const } : {}), createdAt: now, openedAt: null, closedAt: null, exitReason: null, gross: null, charges: null, net: null,
    };
    this.marks.set(instrument.id, quote!.ltp);
    this.journal({
      ...detail, kind: 'TAKEN', qty, entry: price, stop: p.stopPaise, target: p.targetPaise, positionId: p.id,
      reason: `${takenText({ signal: why, side, qty, symbol: instrument.symbol, price: price!, stop: p.stopPaise, target: p.targetPaise })}${byIndex ? ` ${levelsText(watch.underlying, byIndex)}` : ''}`,
    });
    this.say('EXECUTOR', 'working', `${side === 'BUY' ? 'Buy' : 'Sell'} order sent for ${qty} ${instrument.symbol}`);
    await this.executor.open(p, limit);
  }

  /** O2. strikes: the strike comes from the volume of that many insuring options (D105). null: the strike nearest the index. */
  private async contract(name: string, direction: Direction, spot: number, strikes: number | null): Promise<ContractPick> {
    const [all, today] = [this.d.market.options(), istDate(this.d.now())];
    if (strikes === null) return pickOption(all, name, direction, spot, today);
    const list = insurers(all, name, direction, spot, today, strikes);
    return pickInsured(all, name, direction, list, (list.length > 0 && (await this.d.market.volumes?.(list))) || new Map());
  }

  private skip(row: Omit<NewJournalRow, 'mode' | 'ts' | 'day' | 'kind'>, by: Agent, text: string): void {
    this.say(by, 'blocked', `${row.symbol ?? row.underlying} skipped. ${text}`);
    this.journal({ ...row, kind: 'SKIPPED' });
  }

  private onPosition(p: Position, what: 'FILLED' | 'NOT_FILLED' | 'CLOSED' | 'EXITING' | 'NOTE', text?: string): void {
    const s = p.instrument.symbol;
    if (what === 'FILLED' || what === 'CLOSED') this.check.next = 0; // O5: compare after every fill
    switch (what) {
      case 'FILLED': {
        const row = this.d.store.journalForPosition(p.id, 'TAKEN');
        if (row) this.d.store.updateJournal(row.id, { entry: p.entryPaise, stop: p.stopPaise, target: p.targetPaise, qty: p.filledQty });
        return this.say('EXECUTOR', 'ok', `${p.side === 'BUY' ? 'Bought' : 'Sold'} ${p.filledQty} ${s} at ${formatRupees(p.entryPaise)}. Stop ${formatRupees(p.stopPaise)}${p.targetPaise === null ? ', no target' : `, target ${formatRupees(p.targetPaise)}`}`);
      }
      case 'NOT_FILLED':
        this.say('EXECUTOR', 'blocked', `${s} entry was not filled`);
        return this.journal({ kind: 'NOT_FILLED', underlying: p.underlying, symbol: s, signal: p.direction, code: 'ORDER', reason: `The entry order for ${s} was not filled, so there is no trade.`, positionId: p.id });
      case 'EXITING':
        return this.say('EXECUTOR', 'working', `Closing ${s}`);
      case 'NOTE':
        return this.say('EXECUTOR', 'blocked', `${s}: ${text}`);
      case 'CLOSED': {
        const { gross, charges, net } = pnlOf(p, fillsOf(this.d.store.ordersFor(p.id)), 0, this.d.cfg().charges);
        this.d.store.savePosition({ ...p, gross, charges, net });
        this.say('EXECUTOR', 'ok', `Closed ${s} at ${formatRupees(p.exitPaise!)}`);
        this.say('EQUITY', 'ok', `${s} result: net ${formatRupees(net)} after ${formatRupees(charges)} charges`);
        return this.journal({
          kind: 'EXITED', underlying: p.underlying, symbol: s, signal: p.direction, code: p.exitReason, qty: p.filledQty, entry: p.entryPaise, stop: p.stopPaise, target: p.targetPaise,
          exit: p.exitPaise, gross, charges, net, positionId: p.id,
          reason: exitedText({ symbol: s, qty: p.filledQty, exit: p.exitPaise!, reason: p.exitReason!, note: p.exitReason === 'PROFIT_CHECK' ? p.exitNote : undefined, gross, charges, net }),
        });
      }
    }
  }

  private async flatten(reason: ExitReason): Promise<void> {
    // Every position is marked first, so a fault on one can never hide the others.
    await this.advanceAll(this.live().map((p) => this.executor.requestExit(p, reason)));
  }
  private advanceAll(list: Position[]): Promise<void> {
    return all(list.map((p) => () => this.advance(p)));
  }

  // ---- LIVE: the broker is the source of truth (O5) ----

  private canReachBroker(): boolean {
    return this.mode !== 'LIVE' || this.d.status().sessionValid;
  }
  /** What the broker holds in the direction of this position. */
  private async held(p: Position): Promise<number> {
    const net = (await this.d.broker.positions()).find((x) => x.instrumentId === p.instrument.id)?.qty ?? 0;
    return p.side === 'BUY' ? net : -net;
  }

  /** One step for a position. Never carried overnight: anything left from an earlier day is closed at the first chance. */
  private async advance(p: Position): Promise<void> {
    if (p.day === istDate(this.d.now())) return void (await this.executor.step(p));
    // Zerodha closes intraday positions itself, so on a later day there is usually nothing left. The price is in Zerodha's books, not here.
    if (p.mode === 'LIVE' && (await this.held(p)) <= 0) {
      this.d.store.savePosition({ ...moveTo(p, 'UNRESOLVED'), exitReason: 'OUTSIDE', closedAt: this.d.now() });
      return this.system('EXECUTOR', 'blocked', `${p.instrument.symbol} from ${p.day} is no longer open at Zerodha. How it ended is not known here, so it is not in the results. Look it up in the Kite app.`, 'OUTSIDE');
    }
    await this.executor.step(this.executor.requestExit(p, 'TIME'));
  }

  /** Only opening orders stop. Closing never does. */
  private refused(message: string): void {
    if (!accountRefused(message) || this.accountRefused()) return;
    this.d.store.setKv(ACCOUNT_REFUSED_KEY, istDate(this.d.now()));
    this.system('EXECUTOR', 'blocked', 'Zerodha refused the order because of the account itself. LIVE sends no new orders today.', 'ACCOUNT');
  }
  private entryBlock(): { code: string; why: string } | null {
    const gate = this.d.status().blocked?.();
    if (gate) return { code: 'LIVE', why: gate };
    if (this.mode !== 'LIVE') return null;
    if (this.accountRefused()) return { code: 'ACCOUNT', why: 'Zerodha refused an order today because of the account itself, so LIVE sends no new orders today' };
    if (this.check.count > 0) return { code: 'MISMATCH', why: 'TradePilot and Zerodha do not agree on orders or positions' };
    const fresh = this.check.lastOk !== null && this.d.now() - this.check.lastOk < RECONCILE_STALE_MS;
    return fresh ? null : { code: 'MISMATCH', why: 'orders and positions have not been compared with Zerodha in the last 3 minutes' };
  }

  private async reconcile(): Promise<void> {
    this.check.next = this.d.now() + MISMATCH_RECHECK_MS; // also the wait after a failed read
    await this.findLateOrders();
    await this.advanceAll(this.live());
    await this.adoptOutsideFills();
    await this.cancelStrays(this.kill().on);
    const diffs = await this.compare();
    const was = this.check.count;
    const now = this.d.now();
    this.check.diffs = diffs;
    if (diffs.length === 0) {
      Object.assign(this.check, { count: 0, lastOk: now, next: now + RECONCILE_MS });
      if (was >= CONFIRM) this.system('EXECUTOR', 'ok', 'TradePilot and Zerodha agree again. New entries are allowed.', 'MISMATCH');
    } else {
      this.check.count += 1;
      if (this.check.count < CONFIRM) this.check.next = now + RECHECK_MS;
      if (this.check.count === CONFIRM) this.system('EXECUTOR', 'blocked', `TradePilot and Zerodha do not agree. No new trades until they do. ${diffs.map((d) => `${d.what}: here ${d.app}, Zerodha ${d.broker}`).join('. ')}.`, 'MISMATCH');
    }
    this.d.onChange?.();
  }

  /** An order that was given up as "never arrived" can still turn up. Then it counts again. */
  private async findLateOrders(): Promise<void> {
    for (const o of this.live().flatMap((p) => this.d.store.ordersFor(p.id)).filter((x) => x.sendState === 'FAILED' && x.orderId === null)) {
      const seen = await this.d.broker.findByTag(o.tag);
      if (seen) this.d.store.saveOrder({ ...o, sendState: 'SENT', orderId: seen.id, status: seen.status, filled: seen.filled, avgPaise: seen.avgPaise });
    }
  }

  private async compare(): Promise<Mismatch[]> {
    const out: Mismatch[] = [];
    const live = this.live();
    const net = new Map((await this.d.broker.positions()).map((p) => [p.instrumentId, p.qty]));
    const ours = new Map<string, number>();
    for (const p of live) ours.set(p.instrument.id, (ours.get(p.instrument.id) ?? 0) + signedOpen(p));
    for (const id of new Set([...ours.keys(), ...net.keys()])) {
      const [a, b] = [ours.get(id) ?? 0, net.get(id) ?? 0];
      if (a !== b) out.push({ what: `${id} quantity`, app: String(a), broker: String(b) });
    }
    const book = new Map((await this.d.broker.orders()).filter((o) => !isTerminal(o.status)).map((o) => [o.id, o]));
    for (const o of live.flatMap((p) => this.d.store.ordersFor(p.id)).filter((x) => x.orderId !== null && isOpenOrder(x))) {
      const seen = book.get(o.orderId!);
      book.delete(o.orderId!);
      const name = (x: { side: string; qty: number; type: string }) => `${x.side} ${x.qty} ${x.type}`;
      if (seen?.qty === o.qty) continue;
      out.push({ what: `Order ${o.orderId}`, app: name(o), broker: seen ? name(seen) : 'not open' });
      // The broker's number counts. The next step then puts the stop-loss right.
      if (seen) this.d.store.saveOrder({ ...o, qty: seen.qty });
    }
    // An order that is waiting for a tag lookup is not a difference yet.
    const looking = new Set(live.flatMap((p) => this.d.store.ordersFor(p.id)).filter((o) => o.orderId === null && isOpenOrder(o)).map((o) => o.tag));
    for (const o of book.values()) {
      if (!looking.has(o.tag)) out.push({ what: `Order ${o.id} on ${o.instrumentId}`, app: 'not known', broker: `${o.side} ${o.qty} ${o.type}` });
    }
    return out;
  }

  /**
   * The owner, or Zerodha itself, may close a position outside the app. When a finished order in the broker's book explains
   * the missing quantity exactly, it becomes part of the trade, so the stop-loss shrinks or goes and the result is right.
   */
  private async adoptOutsideFills(): Promise<void> {
    const net = new Map((await this.d.broker.positions()).map((p) => [p.instrumentId, p.qty]));
    for (const p of this.live()) {
      const open = Math.abs(signedOpen(p));
      const held = (p.side === 'BUY' ? 1 : -1) * (net.get(p.instrument.id) ?? 0);
      if (open === 0 || held >= open || p.openedAt === null) continue;
      const known = new Set(this.d.store.positions(this.mode, p.day).flatMap((x) => this.d.store.ordersFor(x.id)).flatMap((o) => [o.tag, o.orderId]));
      const found = (await this.d.broker.orders()).filter(
        (o) => o.instrumentId === p.instrument.id && o.side === opposite(p.side) && o.filled > 0 && isTerminal(o.status) && !known.has(o.id) && !known.has(o.tag) && o.updatedAt >= p.openedAt! - 60_000,
      );
      if (open - found.reduce((n, o) => n + o.filled, 0) !== held) continue;
      let left = open;
      for (const o of found) {
        const filled = Math.min(left, o.filled);
        left -= filled;
        if (filled === 0) continue;
        this.d.store.saveOrder({
          tag: `OUT${o.id}`, positionId: p.id, mode: p.mode, purpose: 'EXIT', sendState: 'SENT', orderId: o.id, side: o.side, qty: filled, type: o.type, limitPaise: o.limitPaise,
          triggerPaise: o.triggerPaise, status: 'COMPLETE', filled, avgPaise: o.avgPaise, createdAt: o.updatedAt, triggeredAt: null, cancelAskedAt: null,
        } satisfies OrderRecord);
      }
      this.say('EXECUTOR', 'blocked', `${p.instrument.symbol}: ${open - left} closed outside TradePilot`);
      await this.advance(left === 0 ? this.executor.requestExit(p, 'OUTSIDE') : p);
    }
  }

  /**
   * Cancels orders the app placed for a trade that is over. The kill switch (all) also cancels orders with our kind of tag
   * that the database does not know. Orders the app did not place are left alone (D34).
   */
  private async cancelStrays(all: boolean): Promise<void> {
    const tags = (list: Position[]) => new Set(list.flatMap((p) => this.d.store.ordersFor(p.id)).map((o) => o.tag));
    const inUse = tags(this.live());
    const past = tags(this.d.store.positions(this.mode, istDate(this.d.now())));
    for (const o of await this.d.broker.orders()) {
      if (isTerminal(o.status) || !OUR_TAG.test(o.tag) || inUse.has(o.tag) || (!all && !past.has(o.tag))) continue;
      await this.guard.before('CANCEL');
      await this.d.broker.cancelOrder(o.id).catch((err: unknown) => this.d.onError?.('cancel a stray order', err));
      this.say('EXECUTOR', 'ok', `Cancelled an order TradePilot was not tracking: ${o.side} ${o.qty} ${o.instrumentId}`);
    }
  }

  /** D10: never more than the capital setting, and less after losses. REPLAY keeps its fixed amount (D11). */
  private sizingCapital(setting: number): number {
    if (this.mode === 'REPLAY') return setting;
    const since = this.d.store.getKv<number>(capitalSinceKey(this.mode)) ?? 0;
    return Math.max(0, Math.min(setting, setting + this.d.store.realised(this.mode, { closedAt: since })));
  }

  private lossStops(day: string): LossStop[] {
    const l = this.d.cfg().limits;
    const capital = toPaise(l.capital_rupees);
    const open = (): number => this.live().reduce((sum, p) => sum + this.openPnl(p).net, 0);
    const stop = (id: LossId, word: string, key: string, pct: number, net: () => number, until: string): LossStop => ({
      id, key, floor: lossFloor(capital, pct), net, name: `the ${word} loss limit of ${pct}%`, until,
    });
    const out = [stop('DAY', 'daily', `day-loss:${this.mode}:${day}`, l.max_daily_loss_pct, () => this.dayPnl(day), 'until the next trading day')];
    const [week, total] = [l.max_weekly_loss_pct, l.max_total_loss_pct];
    if (this.mode !== 'LIVE') return out;
    const monday = weekStart(day);
    if (week) out.push(stop('WEEK', 'weekly', `week-loss:${this.mode}:${monday}`, week, () => this.d.store.realised(this.mode, { day: monday }) + open(), 'until next week'));
    if (total) out.push(stop('TOTAL', 'total', `total-loss:${this.mode}`, total, () => this.d.store.realised(this.mode) + open(), 'until the owner raises that limit on another day'));
    return out;
  }
  /** Once reached, it holds: a later profit on an open trade does not lift it. The total one ends when the owner allows a larger loss. */
  private holds(s: LossStop): boolean {
    const saved = this.d.store.getKv<boolean | number>(s.key);
    return typeof saved === 'number' ? s.floor >= saved : saved === true;
  }
  /** The longest loss stop that is on, or null. */
  lossReached(day: string): LossId | null {
    return this.lossStops(day).findLast((s) => this.holds(s))?.id ?? null;
  }
  private longLoss(day: string): string | null {
    const s = this.lossStops(day).findLast((x) => x.id !== 'DAY' && (this.holds(x) || x.net() <= x.floor));
    return s ? `${s.name} was reached, so no new trades ${s.until}` : null;
  }
  private async checkLosses(): Promise<void> {
    let reached: LossStop | undefined;
    for (const s of this.lossStops(istDate(this.d.now()))) {
      if (!this.holds(s)) {
        if (s.net() > s.floor) continue;
        this.d.store.setKv(s.key, s.id === 'TOTAL' ? s.floor : true);
        this.system('RISK', 'blocked', `${s.name.replace('the', 'The')} was reached. Closing everything. No new trades ${s.until}.`, 'G3');
      }
      reached ??= s;
    }
    if (reached) await this.flatten(reached.id === 'DAY' ? 'DAILY_LOSS' : 'LOSS_LIMIT');
  }

  /** Turns the kill switch on at once, then closes everything as the next queued job. */
  private trip(why: string): void {
    if (this.kill().on) return;
    this.d.store.setKv(KILL_KEY, { on: true, why, ts: this.d.now() } satisfies KillState);
    this.system('EXECUTOR', 'blocked', `Kill switch on: ${why}. Pending orders are cancelled, open positions are closed, new entries are blocked.`, 'KILL');
    void this.run('kill', async () => {
      if (!this.canReachBroker()) return;
      await this.flatten('KILL');
      if (this.mode === 'LIVE') await this.cancelStrays(true);
    });
  }

  // ---- logger ----

  private journal(row: Omit<NewJournalRow, 'mode' | 'ts' | 'day'>): void {
    const ts = this.d.now();
    const saved = this.d.store.addJournal({ ...row, mode: this.mode, ts, day: istDate(ts) });
    this.agent('LOGGER', 'ok', `Row ${saved.id} written`);
    this.d.onJournal?.(saved);
    this.d.onChange?.();
  }
  private system(agent: Agent, state: AgentState, text: string, code: string): void {
    this.say(agent, state, text);
    this.journal({ kind: 'SYSTEM', reason: text, code });
  }
  private agent(agent: Agent, state: AgentState, text: string): void {
    this.agents[agent] = { state, text, ts: this.d.now() };
  }
  private say(agent: Agent, state: AgentState, text: string): void {
    this.agent(agent, state, text);
    this.d.store.addEvent({ mode: this.mode, ts: this.d.now(), agent, text });
    this.d.onChange?.();
  }

  private run(where: string, job: () => Promise<void>): Promise<void> {
    const next = this.queue.then(job).catch((err: unknown) => {
      this.d.onError?.(where, err);
      this.agent('EXECUTOR', 'blocked', `A step failed and will be tried again: ${(err as Error).message}`);
      this.d.onChange?.();
    });
    this.queue = next;
    return next;
  }
}
