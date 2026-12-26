// Holds the running mode: builds the engine, plays the sample days, and answers what the screens ask.
import { missingCharges } from '../core/costs.ts';
import { toPaise } from '../core/money.ts';
import { summarise } from '../core/results.ts';
import { dayStatus, istDate, type HolidayFile } from '../core/time.ts';
import type { Candle, Mode } from '../core/types.ts';
import { ReplayBroker } from '../brokers/replay.ts';
import { Engine, KILL_KEY, type KillState } from '../engine/engine.ts';
import { ReplayClock, ReplayDriver, ReplayMarket, SAMPLE } from '../engine/replay-driver.ts';
import type { Agent, JournalRow, Position } from '../engine/types.ts';
import type { AppState, ChartData, Condition, ConnectState, FileStatus, ModeAnswer, ResultsPage, SettingErrors, Settings } from './api-types.ts';
import { loadCharges, loadHolidays, loadReplayCharges, loadSampleCandles, loadStrategy, type StrategyFile } from './config.ts';
import type { Db } from './db.ts';
import type { Env } from './env.ts';
import { log } from './log.ts';
import { loadSettings, saveSection } from './settings.ts';

const AGENT_INFO: [Agent, string, string][] = [
  ['SCANNER', 'Scanner', 'Reads finished 15-minute candles and raises signals'],
  ['RISK', 'Risk Check', 'Blocks a signal that fails any of the ten gates'],
  ['SIZER', 'Sizer', 'Works out the quantity'],
  ['EXECUTOR', 'Executor', 'Places entry, stop-loss and exit orders'],
  ['LOGGER', 'Logger', 'Writes every decision with its reason'],
  ['EQUITY', 'Equity', 'Works out the result after charges'],
  ['EXPLAINER', 'Explainer', 'Rewrites reasons in plain English (AI, optional)'],
];
const LABELS: Record<Mode, string> = { REPLAY: 'Made-up sample data', PAPER: 'Paper results, not real', LIVE: 'Real money' };
const MODE_KEY = 'mode';
const REPLAY_INDEX_KEY = 'replay-index';
const FEED_SIZE = 40;

interface ReplayRig {
  engine: Engine;
  driver: ReplayDriver;
  clock: ReplayClock;
  market: ReplayMarket;
}

export interface RuntimeDeps {
  env: Env;
  db: Db;
  now?: () => number;
  charges?: ReturnType<typeof loadCharges>;
  holidays?: HolidayFile;
}

export class Runtime {
  readonly env: Env;
  readonly db: Db;
  readonly strategy: StrategyFile;
  private readonly now: () => number;
  private readonly charges;
  private readonly holidays: HolidayFile;
  private readonly sample: Candle[] = loadSampleCandles();
  private readonly listeners = new Set<() => void>();
  private settings: Settings;
  private mode: Mode;
  private replay: ReplayRig;
  private replayLoop: Promise<void> | null = null;
  private replayStop = false;

  constructor(d: RuntimeDeps) {
    this.env = d.env;
    this.db = d.db;
    this.now = d.now ?? Date.now;
    this.strategy = loadStrategy();
    this.charges = d.charges ?? loadCharges();
    this.holidays = d.holidays ?? loadHolidays();
    this.settings = loadSettings(d.db, this.strategy);
    this.mode = d.db.getKv<Mode>(MODE_KEY) ?? 'REPLAY';
    this.replay = this.buildReplay(d.db.getKv<number>(REPLAY_INDEX_KEY) ?? 0);
  }

  /** Call once after construction. Recovers open work before anything else (O6 Restart). */
  async start(): Promise<void> {
    await this.replay.engine.recover();
    // A replay that a restart cut short goes on by itself.
    if (this.mode === 'REPLAY' && this.replay.driver.index > 0 && !this.replay.driver.done) this.playReplay();
  }
  async stop(): Promise<void> {
    this.replayStop = true;
    await this.replayLoop;
  }

  onChange(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  private changed = (): void => {
    for (const fn of this.listeners) fn();
  };

  // ---- REPLAY ----

  private buildReplay(index: number): ReplayRig {
    const clock = new ReplayClock(this.sample[0]!.ts);
    const market = new ReplayMarket(clock);
    const broker = new ReplayBroker(this.db, clock.now);
    const charges = loadReplayCharges();
    // D11: REPLAY always uses the shipped values, never the owner's edits.
    const cfg = { signal: this.strategy.signal, gates: this.strategy.gates, execution: this.strategy.execution, limits: this.strategy.paper_limits, charges };
    const engine = new Engine({
      mode: 'REPLAY', store: this.db, broker, simTick: (id, q) => broker.onTick(id, q), market, now: clock.now, sleep: async () => undefined,
      cfg: () => cfg, status: () => ({ sessionValid: false, dayStatus: { kind: 'TRADING' } }),
      onChange: this.changed, onJournal: (row) => this.onJournal(row), onError: (where, err) => log(`engine REPLAY ${where}`, 'step failed', err),
    });
    const driver = new ReplayDriver({ candles: this.sample, engine, clock, market, squareOff: this.strategy.signal.square_off, index });
    driver.restore();
    return { engine, driver, clock, market };
  }

  private async restartReplay(): Promise<void> {
    this.replayStop = true;
    await this.replayLoop;
    this.db.clearReplay();
    this.db.setKv(REPLAY_INDEX_KEY, 0);
    this.replay = this.buildReplay(0);
    this.playReplay();
  }

  private playReplay(): void {
    this.replayStop = false;
    this.replayLoop = (async () => {
      const { driver } = this.replay;
      while (!driver.done && !this.replayStop) {
        await driver.step();
        this.db.setKv(REPLAY_INDEX_KEY, driver.index);
        this.changed();
        await new Promise((r) => setTimeout(r, this.env.replayStepMs));
      }
      this.replayLoop = null;
      this.changed();
    })();
  }

  // ---- what the owner can ask for (S6) ----

  private get engine(): Engine {
    return this.replay.engine;
  }

  async switchMode(mode: string): Promise<ModeAnswer> {
    if (mode === 'REPLAY') {
      this.setMode('REPLAY');
      await this.restartReplay();
      return { ok: true };
    }
    if (mode === 'PAPER') {
      const missing = missingCharges(this.charges);
      if (missing.length > 0) return { ok: false, why: 'PAPER cannot start: config/charges.json is not filled in. The Connect screen lists what is missing.' };
      return { ok: false, why: 'PAPER is not connected yet.' };
    }
    return { ok: false, why: 'LIVE is not built yet. Nothing in this version can place a real order.' };
  }
  private setMode(mode: Mode): void {
    this.mode = mode;
    this.db.setKv(MODE_KEY, mode);
    this.changed();
  }

  async setKill(on: boolean): Promise<void> {
    await this.engine.setKill(on, 'the owner pressed the button');
    this.changed();
  }

  getSettings(): Settings {
    return this.settings;
  }
  changeSetting(section: string, values: unknown): { settings: Settings; errors: SettingErrors } {
    const r = saveSection(this.db, this.strategy, section, values);
    if (Object.keys(r.errors).length === 0) {
      this.settings = r.settings;
      this.db.addEvent({ mode: this.mode, ts: this.now(), agent: 'LOGGER', text: `The owner changed the ${section} settings` });
      this.changed();
    }
    return r;
  }

  private onJournal(_row: JournalRow): void {
    // The Explainer hooks in here in P5.
  }

  // ---- what the screens show ----

  private conditions(): Condition[] {
    const out: Condition[] = [];
    const kill = this.db.getKv<KillState>(KILL_KEY);
    if (kill?.on) out.push({ id: 'KILL_ON', tone: 'bad', title: `Kill switch on: ${kill.why}`, next: 'Open positions are being closed and no new trade can start. Turn it off when you are ready.' });
    const engineDay = istDate(this.mode === 'REPLAY' ? this.replay.clock.now() : this.now());
    if (this.engine.dayLossBreached(engineDay)) out.push({ id: 'DAY_LOSS', tone: 'bad', title: 'Daily loss limit reached', next: 'Everything was closed. New trades can start on the next trading day.' });
    return out;
  }

  state(): AppState {
    const replay = this.mode === 'REPLAY';
    const engine = this.engine;
    const engineNow = replay ? this.replay.clock.now() : this.now();
    const all = this.db.positions(this.mode);
    const closedAll = all.filter((p) => p.state === 'CLOSED');
    const day = istDate(engineNow);
    const closed = replay ? closedAll : closedAll.filter((p) => p.day === day);
    const limits = replay ? this.strategy.paper_limits : this.settings.paper;
    const status = engine.agentStatus();
    const live = engine.live();
    return {
      mode: this.mode,
      label: LABELS[this.mode],
      now: engineNow,
      period: replay ? 'This replay' : 'Today',
      numbers: {
        // Realised only, so it moves only when a trade closes and the feed says why.
        balance: toPaise(limits.capital_rupees) + closedAll.reduce((n, p) => n + (p.net ?? 0), 0),
        trades: closed.length + live.filter((p) => p.filledQty > 0).length,
        wins: closed.filter((p) => p.net! > 0).length,
        losses: closed.filter((p) => p.net! < 0).length,
      },
      kill: engine.kill(),
      conditions: this.conditions(),
      agents: AGENT_INFO.map(([id, name, job]) => ({ id, name, job, ...status[id] })),
      open: live.map((p) => {
        const pnl = engine.openPnl(p);
        return {
          id: p.id, symbol: p.instrument.symbol, direction: p.direction, side: p.side, state: p.state, qty: p.filledQty || p.plannedQty,
          entry: p.entryPaise, stop: p.stopPaise, target: p.targetPaise, last: this.lastPrice(p), ...pnl,
        };
      }),
      closed: closed
        .map((p) => ({
          id: p.id, symbol: p.instrument.symbol, direction: p.direction, side: p.side, qty: p.filledQty, entry: p.entryPaise, exit: p.exitPaise!,
          why: p.exitReason!, net: p.net!, openedAt: p.openedAt!, closedAt: p.closedAt!,
        }))
        .reverse(),
      feed: this.db.events(this.mode, FEED_SIZE).map(({ id, ts, agent, text }) => ({ id, ts, agent, text })),
      chart: this.chart(live, closed),
      replay: replay
        ? { index: this.replay.driver.index, total: this.sample.length, running: this.replayLoop !== null, day: this.replay.driver.index > 0 ? istDate(this.sample[this.replay.driver.index - 1]!.ts) : null }
        : null,
    };
  }

  private lastPrice(_p: Position): number | null {
    return this.replay.market.quote()?.ltp ?? null;
  }

  private chart(live: Position[], closed: Position[]): ChartData | null {
    const seen = this.sample.slice(0, this.replay.driver.index);
    if (seen.length === 0) return null;
    const p = live[0];
    // A fill at a candle's close belongs to that candle, so step back a moment before rounding.
    const candleOf = (ts: number) => seen.findLast((c) => c.ts < ts)?.ts ?? seen[0]!.ts;
    const marks: ChartData['marks'] = [...closed, ...live].flatMap((x) => [
      ...(x.openedAt ? [{ ts: candleOf(x.openedAt), side: x.side, exit: false }] : []),
      ...(x.closedAt ? [{ ts: candleOf(x.closedAt), side: x.side === 'BUY' ? ('SELL' as const) : ('BUY' as const), exit: true }] : []),
    ]);
    return {
      symbol: SAMPLE.symbol,
      candles: seen.map(({ ts, open, high, low, close }) => ({ ts, open, high, low, close })),
      levels: p ? { entry: p.entryPaise, stop: p.stopPaise, target: p.targetPaise } : null,
      marks: marks.sort((a, b) => a.ts - b.ts),
    };
  }

  currentMode(): { mode: Mode; label: string } {
    return { mode: this.mode, label: LABELS[this.mode] };
  }

  results(): ResultsPage {
    const of = (mode: Mode) =>
      summarise(this.db.positions(mode).filter((p) => p.state === 'CLOSED').map((p) => ({ closedAt: p.closedAt!, day: p.day, net: p.net!, gross: p.gross!, charges: p.charges! })));
    return { paper: of('PAPER'), live: of('LIVE'), replay: of('REPLAY') };
  }

  private chargesStatus(): FileStatus {
    const missing = missingCharges(this.charges);
    return missing.length === 0
      ? { ok: true, text: `Filled in, checked on ${this.charges.verified_on}`, missing }
      : { ok: false, text: 'Not filled in. PAPER and LIVE cannot start. Fill config/charges.json on the server from zerodha.com/charges, then restart.', missing };
  }
  private holidaysStatus(): FileStatus {
    const today = dayStatus(this.now(), this.holidays);
    if (!this.holidays.verified_on) return { ok: false, text: 'Not filled in, so every weekday is unknown and nothing trades. Fill config/holidays.json on the server from the NSE and BSE lists, then restart.', missing: [] };
    const covers = `Covers ${this.holidays.covers_from} to ${this.holidays.covers_to}.`;
    return { ok: today.kind !== 'UNKNOWN', text: `${covers} Today: ${today.kind === 'TRADING' ? 'trading day' : today.why}.`, missing: [] };
  }

  connect(): ConnectState {
    const configured = this.env.kiteApiKey !== null && this.env.kiteApiSecret !== null;
    return {
      kite: { configured, loggedIn: false, userMasked: null, expiresAt: null, text: configured ? 'Not logged in' : 'KITE_API_KEY and KITE_API_SECRET are not set on the server' },
      staticIp: { recorded: this.settings.server.static_ip, text: 'Only LIVE needs a static IP. The check arrives with LIVE.' },
      charges: this.chargesStatus(),
      holidays: this.holidaysStatus(),
      feed: { connected: false, text: 'Live prices are off in REPLAY' },
    };
  }
}
