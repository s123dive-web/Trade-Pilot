// Holds the running mode: builds the engine, plays the sample days, and answers what the screens ask.
import { isIP } from 'node:net';
import { ClaudeClient, type AiClient } from '../ai/client.ts';
import { DAILY_CEILING, Explainer, summaryKey, type DaySummary } from '../ai/explainer.ts';
import { computeCharges, grossPnl, missingCharges, type ExecutedOrder } from '../core/costs.ts';
import { toPaise } from '../core/money.ts';
import { peakUse } from '../core/money-in-use.ts';
import { LIVE_PHRASE, liveChecks, MIN_PAPER_SESSIONS, MIN_PAPER_TRADES, paperProven, phraseHolds, rulesOf, type LiveCheck, type PaperRecord } from '../core/live-gate.ts';
import { lossFloor } from '../core/gates.ts';
import { dayText } from '../core/reasons.ts';
import { movingPct } from '../core/scan.ts';
import { ema } from '../core/indicators.ts';
import { scan, waitingFor } from '../core/signals.ts';
import { checkNamed, covers, entryWindow, namedText, opensWith, warmupOf, type NamedRules } from '../core/named.ts';
import { ruleText } from '../core/alerts.ts';
import { ALERTS, changes, LIMITS, listChanges, LIVE_LIMITS, PROFIT_CHECK, RISK_ROOM, SIGNAL, TESTS } from '../core/setting-names.ts';
import { howSure } from '../core/how-sure.ts';
import { limitsInRupees, type LimitsInRupees } from '../core/limits-in-rupees.ts';
import { splits, summarise, type SplitTrade } from '../core/results.ts';
import { leftAlonePrice } from '../core/left-alone.ts';
import { opposite, stopPct, targetPct } from '../core/sizing.ts';
import { CANDLE_MS, DAY, dayStatus, dayWords, SESSION_CLOSE, isSessionOpen, istDate, istMsOfDay, istTime, shortTime, MINUTE, type DayStatus, type HolidayFile } from '../core/time.ts';
import type { Candle, Instrument, Limits, Mode, ResultsToday, SignalConfig } from '../core/types.ts';
import { setForNow } from '../core/strategy-day.ts';
import { KiteApi, KiteError } from '../brokers/kite/api.ts';
import { KiteHttp } from '../brokers/kite/http.ts';
import { PaperBroker } from '../brokers/paper.ts';
import { ReplayBroker } from '../brokers/replay.ts';
import { ACCOUNT_REFUSED_KEY, capitalSinceKey, Engine, KILL_KEY, type KillState, type LossId, openingKey } from '../engine/engine.ts';
import { ReplayClock, ReplayDriver, ReplayMarket, SAMPLE } from '../engine/replay-driver.ts';
import type { Agent, EngineConfig, JournalRow, Position, RuleSet, Watch } from '../engine/types.ts';
import type { AiInfo, AlertsPage, AppState, ChartData, Condition, ConnectState, FileStatus, FilingsPage, HistoryLongPage, HistoryPage, HistoryUsed, LiveInfo, ModeAnswer, ModeResults, Replay, ResultsPage, ScanPage, SettingErrors, Settings, SettingsPage, StrategySets, StrategyValues, Watching } from './api-types.ts';
import { Alerts } from './alerts.ts';
import { Backup } from './backup.ts';
import { loadCharges, loadHalfSpread, loadHolidays, loadNamed, loadPastValues, loadOrderLimits, loadReplayCharges, loadSampleCandles, loadScanConfig, loadStrategy, loadTuned, type StrategyFile } from './config.ts';
import type { Db } from './db.ts';
import { filingAlert, Filings } from './filings.ts';
import type { Env } from './env.ts';
import { History } from './history.ts';
import { KiteSession } from './kite-session.ts';
import { openLiveBroker } from './live.ts';
import { log } from './log.ts';
import { PriceFeed } from './price-feed.ts';
import { Records } from './records.ts';
import { Scanner } from './scanner.ts';
import { replayOf, TimeMachine } from './time-machine.ts';
import { validPostback } from './postback.ts';
import { loadSettings, looserLimits, saveNamed, saveSection, saveStrategyValues, strategySets, type SetUse, testIsOn, testsTurnedOn } from './settings.ts';

const AGENT_INFO: [Agent, string, string][] = [
  ['SCANNER', 'Scanner', 'Reads finished 15-minute candles and raises signals'],
  ['RISK', 'Risk Check', 'Blocks a signal that fails any of the twelve gates'],
  ['SIZER', 'Sizer', 'Works out the quantity'],
  ['EXECUTOR', 'Executor', 'Places entry, stop-loss and exit orders'],
  ['LOGGER', 'Logger', 'Writes every decision with its reason'],
  ['EQUITY', 'Equity', 'Works out the result after charges'],
  ['EXPLAINER', 'Explainer', 'Rewrites reasons in plain English (AI, optional)'],
];
const LABELS: Record<Mode, string> = { REPLAY: 'Made-up sample data', PAPER: 'Paper results, not real', LIVE: 'Real money' };
const LOSS_TEXT: Record<LossId, Pick<Condition, 'title' | 'next' | 'goTo'>> = {
  DAY: { title: 'Daily loss limit reached', next: 'Everything was closed. New trades can start on the next trading day.' },
  WEEK: { title: 'Weekly loss limit reached', next: 'Everything was closed. New LIVE trades can start next week.' },
  TOTAL: { title: 'Total loss limit reached', next: 'Everything was closed, and LIVE stays stopped. Look at the results before you decide anything. Only a higher total loss limit, set on another day, starts it again.', goTo: 'settings' },
};
const MODE_KEY = 'mode';
const REPLAY_INDEX_KEY = 'replay-index';
const IP_CHECK_KEY = 'ip-check';
/** D102: how often the address is checked while real orders are possible, and how soon again after a wrong or missing answer. */
const IP_EVERY_MS = 10 * MINUTE;
const IP_AGAIN_MS = MINUTE;
const PHRASE_KEY = 'live-phrase';
const PAPER_SEEN_KEY = 'paper-results-seen';
const FEED_SIZE = 40;
const CHECK_WAIT_MS = 2 * MINUTE;
/** How long the banner about a failed step stays after the last fault. */
const FAULT_SHOWN_MS = MINUTE;

const closedTrade = (p: Position): SplitTrade => ({
  closedAt: p.closedAt!, day: p.day, net: p.net!, gross: p.gross!, charges: p.charges!,
  underlying: p.underlying, kind: p.instrument.kind === 'OPTION' ? 'OPTION' : 'STOCK', reason: p.exitReason!, test: p.test,
});

/** T3 never acts on past days, because past results calendars are not kept (O21). */
const pastTests = ({ results_skip_on: _t3, ...rest }: Settings['tests']): Settings['tests'] => rest;
const noteOf = (p: Position): string | null => (p.exitReason === 'PROFIT_CHECK' ? (p.exitNote ?? null) : null);
/** Enough candles before a trade for every average: the same 14 days the price feed reads. */
const WARM_UP_MS = 14 * DAY;

/** What the owner changed, with the old and the new value. The server's address is not written down. */
function changedText(before: Settings, after: Settings): string {
  const parts = [
    ...listChanges([...before.watchlist.indices, ...before.watchlist.stocks], [...after.watchlist.indices, ...after.watchlist.stocks]).map((t) => `Watchlist: ${t}`),
    ...changes(LIMITS, before.paper, after.paper).map((t) => `PAPER: ${t}`),
    ...changes(LIVE_LIMITS, before.live, after.live).map((t) => `LIVE: ${t}`),
    ...changes(SIGNAL, before.signal, after.signal),
    ...changes(TESTS, { results_skip_on: false, ...before.tests }, { results_skip_on: false, ...after.tests }).map((t) => `PAPER test: ${t}`),
    ...changes(PROFIT_CHECK, before.profitCheck, after.profitCheck),
    ...changes(RISK_ROOM, before.riskRoom, after.riskRoom),
    ...changes(ALERTS, before.alerts, after.alerts).map((t) => `Alerts: ${t}`),
    ...listChanges(before.alerts.rules.map(ruleText), after.alerts.rules.map(ruleText)).map((t) => `Your alerts: ${t}`),
    ...changes([['enabled', 'AI'], ['model', 'AI model']], before.ai, after.ai),
    ...(before.server.static_ip === after.server.static_ip ? [] : ['Static IP address']),
  ];
  return parts.length === 0 ? 'Nothing is different' : parts.join('. ');
}

interface ReplayRig {
  engine: Engine;
  driver: ReplayDriver;
  clock: ReplayClock;
  market: ReplayMarket;
}

interface LiveRig {
  engine: Engine;
  /** The next read of the broker's book must be a new one. */
  forget: () => void;
}

export interface RuntimeDeps {
  env: Env;
  db: Db;
  now?: () => number;
  /** Left out, a test's own clock is used for both. */
  steady?: () => number;
  charges?: ReturnType<typeof loadCharges>;
  holidays?: HolidayFile;
  /** Stands in for config/strategy-tuned.json in tests. */
  tuned?: unknown;
  /** Tests pass a stand-in. null means no key. */
  ai?: AiClient | null;
  /** Left out, no copies are made. */
  backupDir?: string;
  /** Where past prices are kept (O16). Left out, that section is off. */
  historyPath?: string;
  /** Where the prices of the time machine are kept (O22). Left out, it is off. */
  timeMachinePath?: string;
}

/** How long the switch to LIVE waits for the PAPER trades to close (D94). */
const CLOSE_WAIT_MS = 15_000;

export class Runtime {
  readonly env: Env;
  readonly db: Db;
  readonly strategy: StrategyFile;
  readonly strategySets: StrategySets;
  private readonly now: () => number;
  /** Only goes up, also when the clock of the day is changed (D51). */
  private readonly steady: () => number;
  private readonly charges;
  private readonly orderMax = loadOrderLimits();
  private readonly holidays: HolidayFile;
  private readonly sample: Candle[] = loadSampleCandles();
  private readonly listeners = new Set<() => void>();
  /** As saved. Everything else reads `settings`, which adds the daily switch. */
  private saved: Settings;
  /** The set in use at the last look, while the daily switch is on. */
  private part: 'tuned' | 'default' | null = null;
  private mode: Mode;
  private replay: ReplayRig;
  private replayLoop: Promise<void> | null = null;
  private replayStop = false;
  private replayTurn: Promise<void> = Promise.resolve();
  /** null while config/charges.json is not filled in (U3). */
  private readonly paper: { engine: Engine } | null;
  /** null unless the owner allowed LIVE on the server, or a real position is still open. */
  private readonly live: LiveRig | null;
  /** Live prices, shared by PAPER and LIVE. */
  private readonly feed: PriceFeed | null;
  private readonly kite: { http: KiteHttp; api: KiteApi; session: KiteSession } | null;
  /** The app is closing the PAPER trades to go LIVE (D94). No PAPER trade may start meanwhile. */
  private moving = false;
  /** The last line per watched name. State goes out up to 4 times a second, and candles change every 15 minutes. */
  /** The 15-minute check now being reported in Activity. */
  private check: { closed: number; names: Set<string>; quiet: string[]; short: string[] } | null = null;
  private readonly alone = new Map<string, number>();
  private readonly lines = new Map<string, { candles: Candle[]; settings: Settings['signal']; day: string; line: Watching }>();
  private clock: NodeJS.Timeout | undefined;
  /** D62: when a step last failed, and which faults are in the log already. */
  private faultAt = -Infinity;
  private readonly faults = new Set<string>();
  /** D54: what is kept for judging afterwards. */
  private readonly records: Records;
  private readonly backup: Backup;
  private readonly history: History | null;
  readonly alerts: Alerts;
  private readonly scanCfg = loadScanConfig();
  private readonly scanner: Scanner | null;
  private readonly filings: Filings;
  private readonly timeMachine: TimeMachine | null;
  private readonly ai: AiClient | null;
  /** D97: a check of the login is on its way, and the owner has been told about this block. */
  private checkingLogin = false;
  private lineTold = false;
  /** D102 */
  private checkingIp = false;
  private nextIp = 0;
  private ipWrong = false;
  readonly explainer: Explainer;

  constructor(d: RuntimeDeps) {
    this.env = d.env;
    this.db = d.db;
    this.now = d.now ?? Date.now;
    this.steady = d.steady ?? d.now ?? (() => performance.now());
    this.strategy = loadStrategy();
    this.strategySets = strategySets(this.strategy, d.tuned === undefined ? loadTuned() : d.tuned, loadNamed(), loadPastValues());
    this.charges = d.charges ?? loadCharges();
    this.holidays = d.holidays ?? loadHolidays();
    this.saved = loadSettings(d.db, this.strategy);
    this.mode = d.db.getKv<Mode>(MODE_KEY) ?? 'REPLAY';
    this.records = new Records({ store: d.db, holidays: this.holidays, say: (text) => this.note(text) });
    this.backup = new Backup({ store: d.db, dir: d.backupDir ?? null, say: (text) => this.note(text) });
    this.ai = d.ai !== undefined ? d.ai : d.env.anthropicKey ? new ClaudeClient({ apiKey: d.env.anthropicKey }) : null;
    this.explainer = new Explainer({ store: d.db, client: this.ai, settings: () => this.settings.ai, now: this.now, onChange: this.changed, onError: (err) => log('explainer', 'AI call failed', err) });
    const { kiteApiKey, kiteApiSecret, kiteApiRoot, kiteLoginUrl, dataKey } = d.env;
    if (kiteApiKey && kiteApiSecret) {
      const http = new KiteHttp({ root: kiteApiRoot, apiKey: kiteApiKey, now: this.now, steady: this.steady });
      const api = new KiteApi(http);
      this.kite = { http, api, session: new KiteSession({ store: d.db, api, apiSecret: kiteApiSecret, dataKey, loginUrl: kiteLoginUrl, now: this.now }) };
    } else this.kite = null;
    const ready = missingCharges(this.charges).length === 0;
    this.paper = ready ? { engine: this.buildPaper() } : null;
    this.live = ready && this.kite && (d.env.liveEnabled || d.db.livePositions('LIVE').length > 0) ? this.buildLive(this.kite) : null;
    this.feed = ready && this.kite ? this.buildFeed(this.kite) : null;
    if (this.mode === 'LIVE' && !this.live) this.setMode('PAPER');
    if (this.mode === 'PAPER' && !this.paper) this.mode = 'REPLAY';
    this.replay = this.buildReplay(d.db.getKv<number>(REPLAY_INDEX_KEY) ?? 0);
    this.history = ready && d.historyPath ? new History({
      path: d.historyPath, now: this.now, api: this.kite?.api ?? null, accessToken: () => this.kite?.session.accessToken() ?? null, used: () => this.historyUsed(),
      rest: () => ({ gates: this.strategy.gates, execution: this.paperExecution, charges: this.charges }), onChange: this.changed, onError: (what, err) => log('history', `${what}: failed`, err),
    }) : null;
    this.scanner = this.history && new Scanner({
      db: d.db, now: this.now, api: this.kite?.api ?? null, accessToken: () => this.kite?.session.accessToken() ?? null, cfg: this.scanCfg,
      moved: this.strategySets.named.map((n) => n.rules).find((r) => r.kind === 'day-break') ?? null, free: () => this.history!.settled(), lastMarketDay: () => this.lastMarketDay(),
      sleep: (ms) => new Promise((ok) => setTimeout(ok, ms)), onChange: this.changed, onError: (what, err) => log('scan', `${what}: failed`, err),
    });
    this.timeMachine = this.scanner && d.timeMachinePath ? new TimeMachine({
      path: d.timeMachinePath, db: d.db, now: this.now, api: this.kite?.api ?? null, accessToken: () => this.kite?.session.accessToken() ?? null, stocks: () => this.saved.watchlist.stocks, charges: this.charges,
      free: () => this.history!.settled() && this.scanner!.settled(), lastMarketDay: () => this.lastMarketDay(),
      sleep: (ms) => new Promise((ok) => setTimeout(ok, ms)), onChange: this.changed, onError: (what, err) => log('time machine', `${what}: failed`, err),
    }) : null;
    this.alerts = this.buildAlerts();
    this.filings = new Filings({
      db: d.db, now: this.now, root: d.env.nseRoot, stocks: () => this.saved.watchlist.stocks, tradingDay: () => this.today().kind === 'TRADING', onChange: this.changed, onError: (what, err) => log('filings', `${what}: failed`, err),
      onNew: (f) => {
        const since = this.alerts.filingsSince();
        if (since !== null && f.ts >= since) this.alerts.raise(`FILING:${f.id}`, 'APP', filingAlert(f));
      },
    });
  }

  /** O19. It reads what is stored already, and nothing waits for it. */
  private buildAlerts(): Alerts {
    const quoteOf = (name: string) => {
      const w = this.feed?.watches.find((x) => x.underlying === name);
      return w ? { id: w.instrument.id, quote: this.feed!.quote(w.instrument.id) } : null;
    };
    return new Alerts({
      db: this.db, now: this.now, steady: this.steady, root: this.env.telegramRoot, token: this.env.telegramToken, chatId: this.env.telegramChatId,
      settings: () => this.saved, mode: () => this.mode, conditions: () => this.conditions(), tradingDay: () => this.today().kind === 'TRADING',
      loggedIn: () => this.kite?.session.accessToken() != null, killed: () => this.db.getKv<KillState>(KILL_KEY)?.on === true, strategies: () => this.ticked(),
      price: (name) => {
        const q = quoteOf(name)?.quote;
        return q && this.now() - q.ts <= this.strategy.gates.max_tick_age_seconds * 1000 ? q.ltp : null;
      },
      ref: (name) => this.lastClose(quoteOf(name)?.id),
      say: (text) => this.note(text), onChange: this.changed,
    });
  }
  /** Everything that is ticked under "Strategies that trade", in words. */
  private ticked(): string[] {
    const { both, switchDaily } = this.saved.strategy;
    const main = this.namedOnly ? [] : both ? ['Default', 'Tuned'] : switchDaily ? ['Tuned, then Default'] : [{ default: 'Default', tuned: 'Tuned' }[this.setOf({ rules: rulesOf(this.signalConfig(this.saved)) } as Position)] ?? 'Your own values'];
    return [...main, ...this.named.map((r) => r.name)];
  }
  /** Yesterday's last price: the close of the last 15-minute candle of the market day before today, or null when it is not known (O19). */
  private lastClose(id: string | undefined): number | null {
    if (!id || !this.feed) return null;
    const today = istDate(this.now());
    const before = this.feed.before.get(id);
    const last = [...(this.feed.candles.get(id) ?? []), ...(before?.day === today ? before.candles : [])].filter((c) => istDate(c.ts) < today).reduce<Candle | null>((a, c) => (a && a.ts >= c.ts ? a : c), null);
    if (!last) return null;
    // No market day may lie between that candle and today.
    for (let ts = this.now() - DAY; istDate(ts) > istDate(last.ts); ts -= DAY) if (dayStatus(ts, this.holidays).kind !== 'CLOSED') return null;
    return last.close;
  }
  /** The last market day that has closed, with its prices settled at 15:45, or null when a day on the way is not known. */
  private lastMarketDay(): string | null {
    for (let ts = istMsOfDay(this.now()) >= (SESSION_CLOSE + 15) * MINUTE ? this.now() : this.now() - DAY, n = 0; n < 15; ts -= DAY, n++) {
      const { kind } = dayStatus(ts, this.holidays);
      if (kind !== 'CLOSED') return kind === 'TRADING' ? istDate(ts) : null;
    }
    return null;
  }
  filingsPage(): FilingsPage {
    return this.filings.page();
  }
  /** O21 item 1: how far a watched stock is from yesterday's last price, when that is far. From today's last price. */
  private movingOf(w: Watch, fresh = false): number | null {
    const q = this.feed?.quote(w.instrument.id);
    const now = this.now();
    if (!q || !this.scanCfg || istDate(q.ts) !== istDate(now) || (fresh && now - q.ts > this.strategy.gates.max_tick_age_seconds * 1000)) return null;
    const ref = this.lastClose(w.instrument.id);
    return ref === null ? null : movingPct(q.ltp, ref, this.scanCfg.moving_pct);
  }
  private marks(): AppState['marks'] {
    if (this.mode === 'REPLAY') return {};
    return Object.fromEntries(this.saved.watchlist.stocks.flatMap((name) => {
      const w = this.feed?.watches.find((x) => x.underlying === name);
      const [moving, results] = [w ? this.movingOf(w) : null, this.filings.resultsToday(name) === 'YES'];
      return moving === null && !results ? [] : [[name, { ...(moving === null ? {} : { moving }), ...(results ? { results: true as const } : {}) }]];
    }));
  }
  /** One line in Activity for each stock, day and direction. */
  private reportMoving(): void {
    const now = this.now();
    if (this.mode === 'REPLAY' || !isSessionOpen(now) || this.today().kind !== 'TRADING') return;
    const day = istDate(now);
    const was = this.db.getKv<{ day: string; told: string[] }>('moving');
    const told = was?.day === day ? was.told : [];
    const found = (this.feed?.watches ?? []).filter((w) => w.kind === 'STOCK').flatMap((w) => {
      const pct = this.movingOf(w, true);
      const key = `${w.underlying} ${(pct ?? 0) > 0 ? 'up' : 'down'}`;
      return pct === null || told.includes(key) ? [] : [{ key, text: `${key} ${Math.abs(pct).toFixed(1)}%` }];
    });
    if (found.length === 0) return;
    this.db.setKv('moving', { day, told: [...told, ...found.map((f) => f.key)] });
    for (const f of found) this.note(`Moving from yesterday's last price: ${f.text}`);
  }
  /** O22: for the journal. */
  replaysOf(mode: Mode, ids: string[]): Record<string, Replay> {
    if (mode === 'REPLAY' || !this.timeMachine) return {};
    const want = new Set(ids);
    return Object.fromEntries(this.db.positions(mode).filter((p) => want.has(p.id)).flatMap((p) => {
      const r = replayOf(p, this.db, this.now());
      return r ? [[p.id, r]] : [];
    }));
  }
  scanPage(): ScanPage | null {
    return this.scanner?.page() ?? null;
  }
  runScan(): ModeAnswer {
    return this.scanner?.run() ?? { ok: false, why: 'This part is off, because config/charges.json is not filled in.' };
  }
  alertsPage(): AlertsPage {
    return this.alerts.page();
  }

  /** Call once after construction. Recovers open work before anything else (O6 Restart). */
  async start(): Promise<void> {
    await this.replay.engine.recover();
    await this.paper?.engine.recover();
    await this.live?.engine.recover();
    this.records.started(this.now(), this.mode);
    this.clock = setInterval(() => this.second(), 1000);
    // A replay that a restart cut short goes on by itself.
    if (this.mode === 'REPLAY' && this.replay.driver.index > 0 && !this.replay.driver.done) this.playReplay();
  }
  async stop(): Promise<void> {
    clearInterval(this.clock);
    this.explainer.clear();
    await this.filings.stop();
    await this.timeMachine?.stop();
    await this.scanner?.stop();
    await this.history?.stop();
    await this.stopReplay();
    await this.settle();
    await this.alerts.idle();
    this.feed?.stop();
  }
  /** Resolves when the PAPER and LIVE work started so far is done. */
  async settle(): Promise<void> {
    await this.feed?.idle();
    await this.paper?.engine.idle();
    await this.live?.engine.idle();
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

  /** One at a time: two quick requests must not play into the same tables. */
  private restartReplay(): Promise<void> {
    this.replayTurn = this.replayTurn.then(() => this.startReplay());
    return this.replayTurn;
  }
  private async startReplay(): Promise<void> {
    await this.stopReplay();
    if (this.mode !== 'REPLAY') return; // the owner chose another mode meanwhile
    this.explainer.clear();
    this.db.clearReplay();
    this.db.setKv(REPLAY_INDEX_KEY, 0);
    this.replay = this.buildReplay(0);
    this.playReplay();
  }

  /** A loop, because another request may have started a new run while this one waited. */
  private async stopReplay(): Promise<void> {
    while (this.replayLoop) {
      this.replayStop = true;
      await this.replayLoop;
    }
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
      if (driver.done) for (const day of this.db.journalFacets('REPLAY').days.toReversed()) this.summariseDay('REPLAY', day);
      this.replayLoop = null;
      this.changed();
    })();
  }

  // ---- PAPER and LIVE: live prices ----

  /** What both engines share. Only the broker, the limits and the entry block differ. */
  private priced(mode: 'PAPER' | 'LIVE', limits: () => Limits) {
    return {
      mode, store: this.db, now: this.now, steady: this.steady, sleep: (ms: number) => new Promise<void>((r) => setTimeout(r, ms)),
      market: {
        quote: (id: string) => this.feed?.quote(id) ?? null,
        ensureQuote: async (i: Instrument) => (await this.feed?.ensureQuote(i)) ?? null,
        options: () => this.feed?.options() ?? [],
        circuit: async (i: Instrument) => (await this.feed?.circuit(i)) ?? null,
        ...(mode === 'PAPER' ? { resultsToday: (symbol: string): ResultsToday => this.filings.resultsToday(symbol) } : {}),
        volumes: async (list: Instrument[]) => (await this.feed?.volumes(list)) ?? null,
      },
      cfg: (): EngineConfig => ({
        signal: this.signalConfig(mode === 'LIVE' ? this.saved : this.settings), gates: this.strategy.gates, execution: this.strategy.execution, limits: limits(), charges: this.charges, profitCheck: this.saved.profitCheck.enabled, riskRoom: this.saved.riskRoom.enabled,
        ...(mode === 'PAPER' ? { tests: this.saved.tests, execution: this.paperExecution } : {}),
        sets: this.ruleSets(mode, limits()),
        orderMax: this.orderMax,
      }),
      onChange: this.changed, onJournal: (row: JournalRow) => this.onJournal(row), onError: (where: string, err: unknown) => {
        if ((err as { code?: string }).code === 'ERR_SQLITE_ERROR') this.faultAt = this.now();
        log(`engine ${mode} ${where}`, 'step failed', err);
      },
    };
  }
  /** D78: PAPER may send more order requests a day, because none of them leaves this computer. LIVE and REPLAY keep O6. */
  private get paperExecution(): EngineConfig['execution'] {
    const e = this.strategy.execution;
    return { ...e, max_order_requests_per_day: e.paper_max_order_requests_per_day };
  }
  /** D78: both sets, or none while one set is in use. The tuned set goes first, because it takes no trades after its last entry. */
  private sideBySide(): RuleSet[] {
    const { tuned, default: base } = this.strategySets;
    return this.saved.strategy.both && !this.namedOnly && tuned ? [this.ruleSet('tuned', tuned), this.ruleSet('default', base)] : [];
  }
  // ---- named strategies (D103) ----

  private get namedOnly(): boolean {
    return this.saved.strategy.namedOnly === true;
  }
  /** The ones that are on and whose file is right. */
  private get named(): NamedRules[] {
    return this.strategySets.named.map((n) => n.rules).filter((r) => this.saved.strategy.named?.includes(r.id));
  }
  /** Everything that trades in this mode, or none while one set of values is alone. */
  private ruleSets(mode: 'PAPER' | 'LIVE', limits: Limits): RuleSet[] {
    const signal = this.signalConfig(mode === 'LIVE' ? this.saved : this.settings);
    // In LIVE every set uses the stop-loss and target of the owner's LIVE limits (D104).
    const pair = mode === 'PAPER' ? this.sideBySide() : this.sideBySide().map((s) => ({ ...s, limits }));
    const named = this.named.map((named): RuleSet => ({ name: named.name, signal: { ...signal, ...entryWindow(named) }, limits, named }));
    // Only a named strategy may trade, and its file is broken: then nothing trades, not some other rules.
    if (named.length === 0) return this.namedOnly ? [{ name: 'no', signal, limits, named: { id: '', name: '', indices: [], range_from: '09:30', range_to: '09:45', entry_to: '14:45', stop_points: 1, target_points: 1 } }] : pair;
    const main: RuleSet[] = this.namedOnly ? [] : pair.length > 0 ? pair : [{ name: 'default', quiet: true, signal, limits }];
    return [...main, ...named];
  }
  /** O7: with real money each named strategy needs its own PAPER result, like the values above it (L4). */
  private strategyBlocked(id: string): string | null {
    const r = this.named.find((x) => x.id === id);
    if (r && paperProven(this.recordOf((p) => p.rules === namedText(r)))) return null;
    return `${r?.name ?? 'This strategy'} trades in LIVE only after its own PAPER trades made money over ${MIN_PAPER_SESSIONS} days and ${MIN_PAPER_TRADES} closed trades`;
  }
  /**
   * D103: the owner ticks everything that may trade: 'default', 'tuned' and the ids of the named strategies.
   * use and values are for Undo: the set of values to put back, when that is not simply what is ticked.
   */
  changeRunning(run: unknown, use?: unknown, values?: unknown): { settings: Settings; errors: SettingErrors } {
    const refuse = (why: string) => ({ settings: this.settings, errors: { use: why } });
    const before = this.saved.strategy;
    const names = new Map(this.strategySets.named.map((n) => [n.rules.id, n.rules.name]));
    if (!Array.isArray(run) || !run.every((x): x is string => x === 'default' || x === 'tuned' || (typeof x === 'string' && names.has(x)))) return refuse('There is no such strategy, or its file has a wrong value. Nothing was changed.');
    if (run.length === 0) return refuse('At least one strategy has to stay ticked. To stop all new trades, use the kill switch on Today.');
    const named = [...names.keys()].filter((id) => run.includes(id));
    const [base, tuned] = [run.includes('default'), run.includes('tuned')];
    const only = !base && !tuned;
    const added = named.some((id) => !before.named?.includes(id));
    // Turning a named one off is always allowed. Anything that would let other rules trade real money is not.
    if ((added || only !== this.namedOnly) && (this.mode === 'LIVE' || this.db.livePositions('LIVE').length > 0)) return refuse('This cannot be changed while LIVE is on or a LIVE trade is open. Go back to PAPER first.');
    const two = before.both === true || before.switchDaily;
    const nowTuned = this.setOf({ rules: rulesOf(this.signalConfig(this.saved)) } as Position) === 'tuned';
    const same = only || (base && tuned ? two : !two && tuned === nowTuned);
    const next = use ?? (same ? undefined : base && tuned ? 'both' : tuned ? 'tuned' : 'default');
    if (next !== undefined) {
      const r = this.changeStrategy(next, values);
      if (Object.keys(r.errors).length > 0) return r;
    }
    this.saved = saveNamed(this.db, this.strategy, named, only);
    this.lines.clear();
    const list = [base && !tuned && next === undefined && !two && this.setOf({ rules: rulesOf(this.signalConfig(this.saved)) } as Position) === 'other' ? 'your own values' : base && 'default', tuned && 'tuned', ...named.map((id) => names.get(id)!)].filter((x) => x !== false);
    this.db.addEvent({ mode: this.mode, ts: this.now(), agent: 'LOGGER', text: `The owner chose what trades: ${list.join(', ')}` });
    this.changed();
    return { settings: this.settings, errors: {} };
  }

  private ruleSet<N extends string>(name: N, v: StrategyValues): RuleSet & { name: N } {
    return { name, signal: { ...v.signal, square_off: this.strategy.signal.square_off }, limits: { ...this.saved.paper, ...v.paper } };
  }
  /** O16: the PAPER settings as they are now, whichever set is in use today. */
  private historyUsed(): HistoryUsed {
    const { tuned, default: base } = this.strategySets;
    return {
      watchlist: this.saved.watchlist, sets: [...(tuned ? [this.ruleSet('tuned', tuned)] : []), this.ruleSet('default', base)],
      tests: pastTests(this.saved.tests), profitCheck: this.saved.profitCheck.enabled, halfSpreadPct: loadHalfSpread(), ...(this.saved.riskRoom.enabled ? { riskRoom: true as const } : {}),
    };
  }
  historyPage(): HistoryPage | null {
    return this.history?.page((day) => {
      const closed = this.db.positions('PAPER', day).filter((p) => p.state === 'CLOSED');
      return { trades: closed.length, net: closed.reduce((n, p) => n + (p.net ?? 0), 0) };
    }) ?? null;
  }
  historyLongPage(): HistoryLongPage | null {
    return this.history?.longPage() ?? null;
  }
  runHistory(): ModeAnswer {
    return this.history?.run() ?? { ok: false, why: 'This part is off, because config/charges.json is not filled in.' };
  }
  /** Which of the two sets a trade was made with, from the rules stored on it. */
  private setOf(p: Position): string {
    const named = this.strategySets.named.find((n) => p.rules?.startsWith(`${n.rules.id} `));
    if (named) return named.rules.name;
    const { tuned, default: base } = this.strategySets;
    const made = (v: StrategyValues | null) => v !== null && p.rules === rulesOf({ ...v.signal, square_off: this.strategy.signal.square_off });
    return made(tuned) ? 'tuned' : made(base) ? 'default' : 'other';
  }
  /** LIVE never sees the daily switch: it goes by the saved values. */
  private signalConfig(from = this.settings): SignalConfig {
    return { ...from.signal, square_off: this.strategy.signal.square_off };
  }
  private sessionStatus() {
    return { sessionValid: this.kite?.session.accessToken() != null, dayStatus: this.today() };
  }
  private buildPaper(): Engine {
    const broker = new PaperBroker(this.db, this.now);
    return new Engine({ ...this.priced('PAPER', () => this.settings.paper), broker, simTick: (id, q) => broker.onTick(id, q), status: () => ({ ...this.sessionStatus(), blocked: () => (this.moving ? 'TradePilot is moving to LIVE' : null) }) });
  }
  private buildLive({ http, session }: NonNullable<Runtime['kite']>): LiveRig {
    const broker = openLiveBroker({
      http, accessToken: () => session.accessToken(), onRefused: () => this.sessionRefused(), checks: () => this.liveChecks(), stocksOnly: () => !paperProven(this.paperRecord()), open: () => this.db.livePositions('LIVE'),
    });
    const engine = new Engine({
      // L3 keeps LIVE shut while a limit is empty, and changeSetting() keeps them filled while it is on.
      ...this.priced('LIVE', () => this.settings.live as Limits), broker,
      status: () => ({
        ...this.sessionStatus(),
        strategyBlocked: (id) => this.strategyBlocked(id),
        stocksOnly: () => !paperProven(this.paperRecord()),
        blocked: () => {
          const failed = this.liveChecks().find((c) => !c.pass);
          return this.mode !== 'LIVE' ? 'the mode is not LIVE' : failed ? `${failed.id} ${failed.name}: ${failed.detail}` : null;
        },
      }),
    });
    return { engine, forget: () => broker.forget() };
  }
  private buildFeed({ api, session }: NonNullable<Runtime['kite']>): PriceFeed {
    const engines = [this.paper?.engine, this.live?.engine].filter((e) => e !== undefined);
    return new PriceFeed({
      api, wsRoot: this.env.kiteWsRoot, store: this.db, now: this.now, accessToken: () => session.accessToken(), isTradingDay: () => this.today().kind === 'TRADING',
      want: () => ({ ...this.settings.watchlist, warmupDays: this.settings.signal.warmup_trading_days }),
      warmupFor: (w) => Math.max(0, ...this.namedFor(w).map(warmupOf)),
      openingDays: (w) => Math.max(0, ...this.namedFor(w).filter(opensWith).map(warmupOf)),
      // Only the engine of the current mode may open a trade.
      onOpening: (w, before) => {
        if (this.mode !== 'REPLAY') this.guard('opening check', () => this.engine.onOpening(w, before));
      },
      held: () => engines.flatMap((e) => e.live()).flatMap((p) => [p.instrument, ...(p.byIndex ? [p.byIndex.index] : [])]),
      onTick: (id, q) => {
        for (const e of engines) this.guard(`price for ${e.mode}`, () => void e.onTick(id, q));
        this.guard('screen update', this.changed);
      },
      // Only the engine of the current mode may open a trade.
      onCandles: (w, candles, long) => {
        if (this.mode === 'REPLAY') return;
        this.records.candles(w.underlying, candles);
        this.guard('candle check', () => this.recordCheck(w, candles, long));
        void this.engine.onCandles(w, candles, long);
      },
      onRefused: () => this.sessionRefused(), onLineRefused: () => void this.lineRefused(), onOrder: () => this.orderChanged(), onChange: this.changed, say: (text) => this.note(text),
    });
  }
  private namedFor(w: Watch): NamedRules[] {
    return this.named.filter((r) => covers(r, w));
  }
  /** Display only: which names had no signal on the candle that just closed. The engine reports signals itself. */
  private recordCheck(w: Watch, candles: Candle[], long: Candle[]): void {
    const both = this.sideBySide();
    const broke = this.namedFor(w).some((r) => checkNamed(long, r, w.underlying).signal !== 'NONE');
    if (this.namedOnly && this.namedFor(w).length === 0) return;
    const rows = (both.length > 0 ? both.map((s) => s.signal) : [this.signalConfig()]).map((s) => scan(candles, w.kind === 'STOCK', s).at(-1));
    const row = rows.at(-1);
    if (!row) return;
    const closed = row.ts + CANDLE_MS;
    if (this.check && this.check.closed !== closed) this.reportCheck(true);
    this.check ??= { closed, names: new Set(), quiet: [], short: [] };
    this.check.names.add(w.underlying);
    if (broke || (!this.namedOnly && rows.some((r) => r!.signal !== 'NONE'))) return;
    (!this.namedOnly && rows.some((r) => r!.adx === null || r!.emaSlow === null) ? this.check.short : this.check.quiet).push(w.underlying);
  }
  /** One line for the whole check, once every name is in or the slow ones have had two minutes. */
  private reportCheck(now = false): void {
    const c = this.check;
    if (!c || (!now && !(this.feed?.watches ?? []).filter((w) => !this.namedOnly || this.namedFor(w).length > 0).every((w) => c.names.has(w.underlying)) && this.now() < c.closed + CHECK_WAIT_MS)) return;
    this.check = null;
    const parts = [c.quiet.length > 0 && `no signal on ${c.quiet.join(', ')}`, c.short.length > 0 && `not enough candles yet on ${c.short.join(', ')}`].filter(Boolean);
    if (parts.length > 0) this.note(`${istTime(c.closed)} checked: ${parts.join('; ')}`);
  }
  private sessionRefused(): void {
    if (!this.kite?.session.accessToken()) return;
    this.kite.session.forget();
    this.note('Zerodha refused the session. Log in again on the Connect screen. If it happens again, check that the Kite app has live data.');
  }
  /**
   * D97: a 403 on the price line can be a short block while the login is fine. So Kite is asked about the login itself,
   * and only its own no ends it. The line keeps trying meanwhile.
   */
  private async lineRefused(): Promise<void> {
    const token = this.kite?.session.accessToken();
    if (!token || this.checkingLogin) return;
    this.checkingLogin = true;
    try {
      const answer = await this.kite!.api.checkLogin(token);
      if (this.kite!.session.accessToken() !== token) return; // logged out, or in again, meanwhile
      if (answer === 'REFUSED') return this.sessionRefused();
      if (this.lineTold) return;
      this.lineTold = true;
      this.note(`Zerodha refused the live price connection, but ${answer === 'GOOD' ? 'the login still works' : 'did not say that the login has ended'}. The app keeps the login and tries again by itself.`);
    } catch (err) {
      log('runtime', 'login check failed', err);
    } finally {
      this.checkingLogin = false;
    }
  }
  /** D102: real orders are only taken from the registered address, and a home connection can get another one during the day. */
  private watchAddress(): void {
    const recorded = this.settings.server.static_ip;
    const real = this.mode === 'LIVE' || (this.live?.engine.live().length ?? 0) > 0;
    if (!real || recorded === '' || !isSessionOpen(this.now()) || this.today().kind !== 'TRADING' || this.checkingIp) return;
    const last = this.db.getKv<{ ip: string; ts: number }>(IP_CHECK_KEY);
    if (this.now() < Math.max(this.nextIp, last?.ip === recorded ? last.ts + IP_EVERY_MS : 0)) return;
    this.checkingIp = true;
    this.nextIp = this.now() + IP_AGAIN_MS;
    void this.checkIp().then((r) => {
      const wrong = r.ok && this.addressWrong();
      if (r.ok && wrong !== this.ipWrong) {
        this.ipWrong = wrong;
        this.note(wrong ? 'The internet address of this computer is no longer the one registered at Zerodha. LIVE opens no new trades until it is right again.' : 'The internet address of this computer is the registered one again.');
      }
      this.changed();
    }).catch((err: unknown) => log('runtime', 'address check failed', err)).finally(() => {
      this.checkingIp = false;
    });
  }
  private addressWrong(): boolean {
    const recorded = this.settings.server.static_ip;
    const last = this.db.getKv<{ ip: string }>(IP_CHECK_KEY);
    return recorded !== '' && last !== null && last.ip !== recorded;
  }
  /** A hint that an order changed. The engine then reads the order book itself. */
  private orderChanged(): void {
    this.live?.forget();
    void this.live?.engine.nudge();
  }
  /** S9: true when the message really came from Kite. Its contents are never used. */
  postback(body: unknown): boolean {
    if (!this.env.kiteApiSecret || !validPostback(body, this.env.kiteApiSecret)) return false;
    this.orderChanged();
    return true;
  }

  /** One failed step, such as a save on a full disk, must not stop the app or the steps after it (D62). */
  private guard(where: string, step: () => void): void {
    try {
      step();
    } catch (err) {
      this.faultAt = this.now();
      const text = `${where} ${(err as Error).message}`;
      if (!this.faults.has(text)) log('runtime', `${where}: step failed`, err);
      this.faults.add(text);
    }
  }

  /** Runs once a second. The order counts: what protects an open trade does not wait for what is only for the screen. */
  second(): void {
    this.guard('session', () => this.endOfSession());
    // PAPER and LIVE cannot be left for REPLAY while a trade is open, so REPLAY never needs live prices.
    this.guard('live prices', () => (this.mode === 'REPLAY' ? this.feed?.stop() : this.feed?.second()));
    if (this.feed?.connected) this.lineTold = false;
    this.guard('PAPER timer', () => void this.paper?.engine.onTimer());
    this.guard('LIVE timer', () => {
      if (this.live && (this.mode === 'LIVE' || this.live.engine.live().length > 0)) void this.live.engine.onTimer();
    });
    this.guard('address', () => this.watchAddress());
    this.guard('backup', () => this.backup.second(this.now()));
    this.guard('records', () => this.records.second(this.now(), this.mode, () => this.openMarks()));
    this.guard('candle check', () => this.reportCheck());
    this.guard('daily switch', () => this.reportPart());
    this.guard('past prices', () => this.history?.second());
    this.guard('scan', () => this.scanner?.second());
    this.guard('time machine', () => this.timeMachine?.second());
    this.guard('moving', () => this.reportMoving());
    this.guard('filings', () => this.mode !== 'REPLAY' && this.filings.second());
    this.guard('day summary', () => {
      const day = istDate(this.now());
      if (this.paper && this.mode !== 'REPLAY' && istMsOfDay(this.now()) >= SESSION_CLOSE * MINUTE && !this.db.getKv(summaryKey(this.mode, day))) this.summariseDay(this.mode, day);
    });
    this.guard('alerts', () => this.alerts.second());
  }
  private endOfSession(): void {
    if (this.kite?.session.expire()) this.note('The Zerodha session ended at 06:00, as it does every day. Log in again to continue.');
    // O7: LIVE never survives 06:00 IST.
    if (this.mode === 'LIVE' && !phraseHolds(this.db.getKv<number>(PHRASE_KEY), this.now())) {
      this.setMode('PAPER');
      this.note('LIVE ended at 06:00, as it does every day. The app is back in PAPER.');
    }
  }
  /** D54: every filled open trade that has a price, as if it were closed at that price. */
  private openMarks(): { positionId: string; last: number; quoteTs: number; gross: number; net: number }[] {
    return [this.paper?.engine, this.live?.engine].filter((e) => e !== undefined).flatMap((e) =>
      e.live().filter((p) => p.filledQty > p.exitedQty).flatMap((p) => {
        const q = this.feed?.quote(p.instrument.id);
        const { gross, net } = e.openPnl(p);
        return q ? [{ positionId: p.id, last: q.ltp, quoteTs: q.ts, gross, net }] : [];
      }),
    );
  }
  private today(): DayStatus {
    return dayStatus(this.now(), this.holidays);
  }
  /** A line in the activity feed of the mode that uses live prices. */
  private note(text: string): void {
    this.db.addEvent({ mode: this.mode === 'LIVE' ? 'LIVE' : 'PAPER', ts: this.now(), agent: 'SCANNER', text });
    this.changed();
  }

  // ---- Zerodha login (S4: on Zerodha's own page, by the owner) ----

  startKiteLogin(): ModeAnswer & { url?: string } {
    if (!this.kite) return { ok: false, why: 'KITE_API_KEY and KITE_API_SECRET are not set on the server.' };
    return { ok: true, url: this.kite.session.startLogin() };
  }
  async finishKiteLogin(requestToken: unknown, state: unknown): Promise<ModeAnswer> {
    if (!this.kite) return { ok: false, why: 'KITE_API_KEY and KITE_API_SECRET are not set on the server.' };
    try {
      const r = await this.kite.session.finishLogin(requestToken, state);
      if (r.ok) this.note('Logged in to Zerodha for today');
      return r;
    } catch (err) {
      if (!(err instanceof KiteError)) throw err;
      return { ok: false, why: err.kind === 'NETWORK' ? 'Zerodha did not answer.' : `Zerodha said no: ${err.message}.` };
    }
  }
  async kiteLogout(): Promise<ModeAnswer> {
    await this.paper?.engine.idle(); // a PAPER entry may be on its way
    const open = this.openMode();
    if (open) return { ok: false, why: `A ${open} position is open and needs live prices. Wait until it closes, or press the kill switch.` };
    const token = this.kite?.session.accessToken();
    this.kite?.session.forget();
    // Our copy is gone either way. Kite's copy dies by itself at 06:00.
    if (token) await this.kite!.api.logout(token).catch(() => undefined);
    this.note('Logged out of Zerodha');
    return { ok: true };
  }
  /** L5: asks an echo service for this server's outbound address and compares it with the one the owner recorded. */
  async checkIp(): Promise<ModeAnswer> {
    let seen = '';
    try {
      const res = await fetch(this.env.ipEchoUrl, { signal: AbortSignal.timeout(5000) });
      if (res.ok) seen = (await res.text()).trim();
    } catch {
      // Falls through to the answer below.
    }
    if (isIP(seen) === 0) return { ok: false, why: 'The address check did not get an answer. Try again.' };
    this.db.setKv(IP_CHECK_KEY, { ip: seen, ts: this.now() });
    return { ok: true };
  }

  // ---- what the owner can ask for (S6) ----

  private get engine(): Engine {
    return this.mode === 'REPLAY' ? this.replay.engine : this.mode === 'LIVE' ? this.live!.engine : this.paper!.engine;
  }
  /** The mode that has a position or an order open, or null. */
  private openMode(): 'PAPER' | 'LIVE' | null {
    return this.db.livePositions('LIVE').length > 0 ? 'LIVE' : this.db.livePositions('PAPER').length > 0 ? 'PAPER' : null;
  }

  /** L4 (D56): PAPER trades count only when they were made the way LIVE would make them now. */
  private paperRecord(): PaperRecord {
    const filled = Object.fromEntries(Object.entries(this.settings.live).filter(([, v]) => v !== null));
    const limits: Limits = { ...this.settings.paper, ...filled };
    const named = this.named.map(namedText);
    if (this.namedOnly) return this.recordOf((p) => named.includes(p.rules ?? ''));
    const of = (rules: string) => this.recordOf((p) => {
      const kind = p.instrument.kind === 'OPTION' ? 'OPTION' : 'STOCK';
      return p.rules === rules && p.stopPct === stopPct(limits, kind) && p.targetPct === targetPct(limits, kind)
        // Options never get the check, so its switch says nothing about them.
        && (kind === 'OPTION' || (p.profitCheck === true) === this.saved.profitCheck.enabled);
    });
    const pair = this.sideBySide().map((s) => ({ ...of(rulesOf(s.signal)), of: s.name }));
    // Real money for two sets needs a result of each, so the one that is not there yet speaks for both (D104).
    return pair.length > 0 ? (pair.find((r) => !paperProven(r)) ?? pair[0]!) : of(rulesOf(this.signalConfig(this.saved)));
  }
  private recordOf(counts: (p: Position) => boolean): PaperRecord {
    const closed = this.db.positions('PAPER').filter((p) => p.state === 'CLOSED');
    const same = closed.filter((p) => p.test === undefined && counts(p));
    const { sessions, trades, net } = summarise(same.map(closedTrade));
    return { sessions, trades, net, others: closed.length - same.length, switching: this.saved.strategy.switchDaily && !this.namedOnly, testing: testIsOn(this.saved.tests), seen: this.db.getKv(PAPER_SEEN_KEY) === this.liveRules() };
  }
  /** Everything LIVE would trade by, as one text. */
  private liveRules(): string {
    const { stop_loss_pct_options: a, target_pct_options: b, stop_loss_pct_stocks: c, target_pct_stocks: d } = this.settings.live;
    return `${rulesOf(this.signalConfig(this.saved))} options=${a}/${b} stocks=${c}/${d}${this.saved.profitCheck.enabled ? ' profit-check' : ''}${this.named.map((r) => ` ${namedText(r)}`).join('')}${this.namedOnly ? ' only' : this.sideBySide().length > 0 ? ' both' : ''}`;
  }

  /** O7, worked out from the server's own data every time. */
  private liveChecks(): LiveCheck[] {
    return liveChecks({
      now: this.now(), enabled: this.env.liveEnabled, charges: { missing: missingCharges(this.charges), verifiedOn: this.charges.verified_on }, limits: this.settings.live,
      paper: this.paperRecord(), staticIp: { recorded: this.settings.server.static_ip, check: this.db.getKv(IP_CHECK_KEY) },
      loggedIn: this.kite?.session.accessToken() != null, phraseAt: this.db.getKv<number>(PHRASE_KEY),
    });
  }
  liveInfo(): LiveInfo {
    const checks = this.liveChecks();
    return { on: this.mode === 'LIVE', checks, ready: this.live !== null && checks.every((c) => c.pass || c.id === 'L7'), phrase: LIVE_PHRASE, paperOpen: this.db.livePositions('PAPER').length };
  }
  /** L4: the owner looked at the PAPER results. It counts only once there is enough to look at. */
  paperResultsSeen(): void {
    const { trades, sessions } = this.paperRecord();
    if (trades >= MIN_PAPER_TRADES && sessions >= MIN_PAPER_SESSIONS) this.db.setKv(PAPER_SEEN_KEY, this.liveRules());
  }

  /** closePaper: the owner asked to close the open PAPER trades and go LIVE in one step (D94). */
  async switchMode(mode: string, phrase?: unknown, closePaper = false): Promise<ModeAnswer> {
    if (this.moving) return { ok: false, why: 'TradePilot is already closing the PAPER trades to go LIVE. Wait a few seconds.' };
    // A PAPER entry may be on its way. Without this wait it could open after the prices were switched off.
    await this.paper?.engine.idle();
    const open = this.openMode();
    if (mode === 'LIVE' && open === 'PAPER' && closePaper) return this.closePaperThenLive(phrase);
    if (open && open !== mode && mode !== this.mode) return { ok: false, why: `A ${open} position is open. Wait until it closes, or press the kill switch, then switch.` };
    if (mode === 'REPLAY') {
      this.setMode('REPLAY');
      await this.restartReplay();
      return { ok: true };
    }
    if (mode === 'PAPER') {
      if (!this.paper) return { ok: false, why: 'PAPER cannot start: config/charges.json is not filled in. The Connect screen lists what is missing.' };
      if (!this.kite) return { ok: false, why: 'PAPER needs live prices, and KITE_API_KEY and KITE_API_SECRET are not set on the server.' };
      await this.stopReplay();
      this.setMode('PAPER');
      this.second();
      return { ok: true };
    }
    if (mode === 'LIVE') return this.switchToLive(phrase);
    return { ok: false, why: 'There is no such mode.' };
  }
  /** Nothing is closed unless LIVE could start right now. The checks run again once the trades have closed. */
  private async closePaperThenLive(phrase: unknown): Promise<ModeAnswer> {
    const refused = this.liveRefused(phrase);
    if (refused) return refused;
    const left = () => this.db.livePositions('PAPER').length;
    this.moving = true;
    try {
      this.note(`The owner asked for LIVE. Closing ${left()} PAPER trade${left() === 1 ? '' : 's'} at the current price first.`);
      await this.paper!.engine.closeForSwitch();
      for (const end = performance.now() + CLOSE_WAIT_MS; left() > 0 && performance.now() < end; ) {
        await new Promise((r) => setTimeout(r, 100));
        await this.paper!.engine.idle();
      }
      if (left() > 0) return { ok: false, why: `${left()} PAPER trade${left() === 1 ? ' is' : 's are'} still waiting for a price to close at. LIVE has not started. Try again in a minute.` };
      const r = await this.switchToLive(phrase);
      return r.ok ? r : { ok: false, why: `The PAPER trades are closed, but LIVE did not start. ${r.why}` };
    } finally {
      this.moving = false;
    }
  }
  /** Why LIVE cannot start now, or null. */
  private liveRefused(phrase: unknown): ModeAnswer | null {
    const missing = this.liveChecks().find((c) => !c.pass && c.id !== 'L7');
    if (missing) return { ok: false, why: `${missing.id} ${missing.name}: ${missing.detail}` };
    if (!this.live) return { ok: false, why: 'LIVE could not start on the server. Restart it and try again.' };
    if (phrase !== LIVE_PHRASE) return { ok: false, why: `Type ${LIVE_PHRASE} exactly, in capitals.` };
    return null;
  }
  private async switchToLive(phrase: unknown): Promise<ModeAnswer> {
    if (this.mode === 'LIVE') return { ok: true };
    const refused = this.liveRefused(phrase);
    if (refused) return refused;
    await this.stopReplay();
    this.db.delKv(ACCOUNT_REFUSED_KEY); // D95: the owner says to try again
    this.db.setKv(PHRASE_KEY, this.now());
    this.setMode('LIVE');
    this.note('The owner switched to LIVE. Real orders can be placed until 06:00 tomorrow.');
    this.second();
    return { ok: true };
  }
  private setMode(mode: Mode): void {
    // Leaving LIVE uses up the phrase, so going back needs it again.
    if (mode !== 'LIVE') this.db.delKv(PHRASE_KEY);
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
  /** O11: for the screen. Nothing else uses these amounts. */
  settingsPage(): SettingsPage {
    const s = this.settings;
    const watched = { indices: s.watchlist.indices.length, stocks: s.watchlist.stocks.length };
    // Each named strategy that may trade can hold its own index trades too (D103).
    const of = (limits: Limits, pair = 1, named = this.named) => {
      const sets = this.namedOnly ? 0 : pair;
      const more = named.reduce((n, r) => n + s.watchlist.indices.filter((underlying) => covers(r, { kind: 'INDEX', underlying })).length, 0);
      const others = named.filter((r) => covers(r, { kind: 'STOCK', underlying: '' })).length;
      return limitsInRupees(limits, { indices: watched.indices * sets + more, stocks: watched.stocks * (sets + others) }, this.strategy.gates.max_same_way_index_trades * (sets + named.length - others), this.charges);
    };
    // In LIVE the sets never hold more index trades together than one set could (D104).
    const live = (limits: Limits) => limitsInRupees(limits, { indices: watched.indices, stocks: this.namedOnly && !this.named.some((r) => covers(r, { kind: 'STOCK', underlying: '' })) ? 0 : watched.stocks }, this.strategy.gates.max_same_way_index_trades, this.charges);
    // Side by side each set can hold its own trades, so the amounts are those of the set that risks more on an option.
    const paper = this.sideBySide().map((x) => of(x.limits, 2)).reduceRight<LimitsInRupees | null>((a, b) => (a && a.options.risk >= b.options.risk ? a : b), null);
    return { ...s, inRupees: { paper: paper ?? of(s.paper), live: Object.values(s.live).includes(null) ? null : live(s.live as Limits) } };
  }
  /** The settings in use right now. With both sets side by side they are the default set (D78). With the daily switch on, the entry rules and PAPER option limits come from the set for this moment (D59). */
  private get settings(): Settings {
    const part = this.partNow();
    if (!part) return this.saved;
    const set = this.strategySets[part] ?? this.strategySets.default;
    return { ...this.saved, signal: set.signal, paper: { ...this.saved.paper, ...set.paper } };
  }
  private partNow(): 'tuned' | 'default' | null {
    if (this.saved.strategy.both) return 'default';
    if (!this.saved.strategy.switchDaily) return null;
    const { tuned } = this.strategySets;
    return tuned ? setForNow(this.now(), tuned.signal.entry_to, () => this.db.livePositions('PAPER').map((p) => p.createdAt)) : 'default';
  }
  /** One line in Activity when the day moves on to the default values. */
  private reportPart(): void {
    const was = this.part;
    this.part = this.mode === 'PAPER' ? this.partNow() : null;
    if (was === 'tuned' && this.part === 'default') this.note('The morning is over and its trades have closed. New signals use the default values for the rest of the day.');
    if (was !== this.part) this.changed();
  }
  changeSetting(section: string, values: unknown): { settings: Settings; errors: SettingErrors } {
    const when = section === 'live' ? this.liveInPlay() : null;
    const looser = when ? looserLimits(this.settings.live, values, when) : {};
    if (Object.keys(looser).length > 0) return { settings: this.settings, errors: looser };
    const locked = this.setBySwitch(section, values);
    if (Object.keys(locked).length > 0) return { settings: this.settings, errors: locked };
    const tests = section === 'tests' ? this.testsRefused(values) : {};
    if (Object.keys(tests).length > 0) return { settings: this.settings, errors: tests };
    const room = section === 'riskRoom' ? this.roomRefused(values) : {};
    if (Object.keys(room).length > 0) return { settings: this.settings, errors: room };
    const before = this.settings;
    const r = saveSection(this.db, this.strategy, section, values);
    if (Object.keys(r.errors).length === 0) {
      this.saved = r.settings;
      if (r.settings.paper.capital_rupees !== before.paper.capital_rupees) this.db.setKv(capitalSinceKey('PAPER'), this.now());
      if (r.settings.live.capital_rupees !== before.live.capital_rupees) this.db.setKv(capitalSinceKey('LIVE'), this.now());
      if (section === 'watchlist') this.feed?.reload();
      if (section === 'alerts') this.alerts.rulesSaved(before.alerts.rules, r.settings.alerts.rules);
      this.db.addEvent({ mode: this.mode, ts: this.now(), agent: 'LOGGER', text: `The owner saved the ${section} settings. ${changedText(before, this.settings)}` });
      this.changed();
    }
    return { ...r, settings: this.settings };
  }
  /** The daily switch fills in the entry rules and PAPER option limits, so own values for them are refused while it is on (D59). */
  private setBySwitch(section: string, values: unknown): SettingErrors {
    const { switchDaily, both } = this.saved.strategy;
    if ((!switchDaily && !both) || (section !== 'signal' && section !== 'paper') || typeof values !== 'object' || values === null) return {};
    const asked = values as Record<string, unknown>;
    const other = (s: StrategyValues) => Object.entries(s[section]).filter(([k, v]) => k !== 'square_off' && asked[k] !== v).map(([k]) => k);
    const sets = [this.strategySets.default, both ? null : this.strategySets.tuned].filter((s) => s !== null);
    // The screen can be half a minute behind the move to the other set. Those values are still not the owner's own.
    if (sets.some((s) => other(s).length === 0)) return {};
    const now = this.settings;
    return Object.fromEntries(other({ signal: now.signal, paper: { stop_loss_pct_options: now.paper.stop_loss_pct_options, target_pct_options: now.paper.target_pct_options } }).map((k) => [k, `${both ? 'Both sets are in use, and they set this.' : 'The daily switch sets this.'} To use your own value, first press "Use default values" or "Use tuned values".`]));
  }
  /** O13 item 3: when a PAPER test cannot be turned on. Turning one off always works. */
  private testsRefused(values: unknown): SettingErrors {
    const why = this.mode === 'LIVE' ? 'A PAPER test cannot be turned on while LIVE is on. Go back to PAPER first.'
      : this.db.livePositions('LIVE').length > 0 ? 'A PAPER test cannot be turned on while a LIVE trade is open. Wait until it closes.'
      : this.saved.strategy.both ? 'A PAPER test cannot be turned on while both sets are in use, or the results could not be told apart. Under Numbers for Default and Tuned, press "Use default values" or "Use tuned values" first.'
      : this.saved.strategy.switchDaily ? 'A PAPER test cannot be turned on while the daily switch is on. Under Numbers for Default and Tuned, press "Use default values" or "Use tuned values" first.' : null;
    return why ? Object.fromEntries(testsTurnedOn(this.saved.tests, values).map((k) => [k, why])) : {};
  }
  /** O23 item 5: off is a looser limit, so it is refused as one (D57). On is always allowed. */
  private roomRefused(values: unknown): SettingErrors {
    const when = this.saved.riskRoom.enabled && (values as { enabled?: unknown } | null)?.enabled === false ? this.liveInPlay() : null;
    return when ? { enabled: `Cannot be turned off ${when}` } : {};
  }
  /** Why LIVE limits can only get stricter now, or null (D57). */
  private liveInPlay(): string | null {
    if (this.mode === 'LIVE') return 'while LIVE is on';
    if (this.db.livePositions('LIVE').length > 0) return 'while a LIVE trade is open';
    return this.db.positions('LIVE', istDate(this.now())).some((p) => p.state !== 'NOT_FILLED') ? 'today, because LIVE has traded today' : null;
  }
  /** One button, one set (D55). The browser names a set and the server fills in the values; `values` is only for Undo. */
  changeStrategy(use: unknown, values: unknown): { settings: Settings; errors: SettingErrors } {
    const refuse = (why: string) => ({ settings: this.settings, errors: { use: why } });
    if (use !== 'default' && use !== 'tuned' && use !== 'own' && use !== 'switch' && use !== 'both') return refuse('There is no such set of values.');
    const tuned = use === 'tuned' || use === 'switch' || use === 'both';
    const how: SetUse = use === 'switch' || use === 'both' ? use : 'one';
    if (tuned && (this.mode === 'LIVE' || this.db.livePositions('LIVE').length > 0)) return refuse('The tuned values are not proven, so they cannot be picked while LIVE is on or a LIVE trade is open. Go back to PAPER first.');
    if (tuned && !this.strategySets.tuned) return refuse('config/strategy-tuned.json is missing or has a wrong value. Nothing was changed.');
    if (how !== 'one' && testIsOn(this.saved.tests)) return refuse('A PAPER test is on. Turn it off under PAPER tests first, so the results can be told apart.');
    const before = this.settings;
    const r = saveStrategyValues(this.db, this.strategy, use === 'own' ? values : this.strategySets[use === 'default' || use === 'both' ? 'default' : 'tuned'], how);
    if (Object.keys(r.errors).length === 0) {
      this.saved = r.settings;
      this.part = this.partNow();
      this.lines.clear();
      const what = use === 'both' ? 'chose the default and the tuned rules side by side' : use === 'switch' ? 'chose the tuned values for the morning and the default values after that' : use === 'own' ? 'went back to the earlier strategy values' : `switched to the ${use} strategy values`;
      this.db.addEvent({ mode: this.mode, ts: this.now(), agent: 'LOGGER', text: `The owner ${what}. ${changedText(before, this.settings)}` });
      this.changed();
    }
    return { ...r, settings: this.settings };
  }

  private onJournal(row: JournalRow): void {
    this.explainer.explain(row);
  }
  private summariseDay(mode: Mode, day: string): void {
    const rows = this.db.journal({ mode, day }).reverse();
    const of = (kind: JournalRow['kind']) => rows.filter((r) => r.kind === kind);
    const taken = of('TAKEN').length;
    const skipped = of('SKIPPED').map((r) => ({ code: r.code ?? '' }));
    if (rows.every((r) => r.kind === 'SYSTEM')) return;
    const closed = of('EXITED').map((r) => ({ net: r.net!, charges: r.charges! }));
    this.explainer.summarise(mode, day, dayText({ signals: taken + skipped.length, taken, skipped, notFilled: of('NOT_FILLED').length, closed }), rows);
  }
  summaries(mode: Mode, days: string[]): ({ day: string } & DaySummary)[] {
    return days.flatMap((day) => {
      const s = this.db.getKv<DaySummary>(summaryKey(mode, day));
      return s ? [{ day, ...s }] : [];
    });
  }
  /** D18: the models this key can use, read live from the provider. */
  async aiInfo(): Promise<AiInfo> {
    const base = { keySet: this.ai !== null, used: this.explainer.usedToday(), ceiling: DAILY_CEILING };
    if (!this.ai) return { ...base, models: [], problem: 'ANTHROPIC_API_KEY is not set on the server. Everything works without it.' };
    try {
      return { ...base, models: await this.ai.models(), problem: null };
    } catch (err) {
      log('explainer', 'the model list did not load', err);
      return { ...base, models: [], problem: 'The model list did not load. Check the AI key on the server, then try again.' };
    }
  }

  // ---- what the screens show ----

  private conditions(): Condition[] {
    const out: Condition[] = [];
    const kill = this.db.getKv<KillState>(KILL_KEY);
    if (kill?.on) out.push({ id: 'KILL_ON', tone: 'bad', title: `Kill switch on: ${kill.why}`, next: `${this.engine.live().length > 0 ? 'Open positions are being closed' : 'No position is open'}, and no new trade can start. Turn it off at the top when you are ready.` });
    const engineDay = istDate(this.mode === 'REPLAY' ? this.replay.clock.now() : this.now());
    if (this.now() - this.faultAt < FAULT_SHOWN_MS) out.push({ id: 'STEP_FAILED', tone: 'bad', title: 'TradePilot could not save or finish a step', next: 'It keeps trying every second. Check that the disk of this computer is not full. If this stays, close TradePilot and start it again.' });
    const loss = this.engine.lossReached(engineDay);
    if (loss) out.push({ id: `${loss}_LOSS`, tone: 'bad', ...LOSS_TEXT[loss] });
    const open = this.openMode();
    if (!this.paper && open) {
      out.push({
        id: 'CHARGES_MISSING', tone: 'bad', title: `${open} is stopped with a position open`, goTo: 'connect',
        next: `config/charges.json is no longer filled in. Fill it and restart, and the position will be closed.${open === 'LIVE' ? ' Until then only the stop-loss order at Zerodha protects it. You can close it in the Kite app.' : ''}`,
      });
    }
    if (this.live) out.push(...this.liveConditions(this.live.engine));
    if (this.mode !== 'REPLAY') out.push(...this.priceConditions());
    return out;
  }
  private liveConditions(engine: Engine): Condition[] {
    const out: Condition[] = [];
    const wrong = engine.mismatches();
    if (wrong.length > 0) {
      out.push({
        id: 'MISMATCH', tone: 'bad', title: 'TradePilot and Zerodha do not agree',
        next: `${wrong.map((m) => `${m.what}: TradePilot ${m.app}, Zerodha ${m.broker}`).join('. ')}. No new trade starts until they match. Exits go on. Check your orders in the Kite app.`,
      });
    }
    const holding = engine.live().length > 0;
    // D96: the comparison only runs while LIVE is the mode or a real position is open, so only then can it be late.
    if ((this.mode === 'LIVE' || holding) && engine.notCompared()) {
      out.push({ id: 'NOT_COMPARED', tone: 'bad', title: 'Orders could not be compared with Zerodha for 3 minutes', next: 'No new trade starts until it works again. The app keeps trying. Check your orders in the Kite app.' });
    }
    if (this.mode === 'LIVE' && engine.accountRefused()) {
      out.push({ id: 'ACCOUNT_REFUSED', tone: 'bad', title: 'Zerodha refused an order because of your account', next: 'LIVE sends no new orders today. Open the Kite app and fix what Zerodha asks for. Its exact words are in Activity. PAPER can trade meanwhile: go back to it in Settings. If Zerodha fixes it today, switch LIVE on again there.', goTo: 'settings' });
    }
    if (holding && !this.kite?.session.accessToken()) {
      out.push({ id: 'LIVE_OPEN', tone: 'bad', title: 'A real position may still be open', next: 'TradePilot cannot manage it without a Zerodha login. Log in now, or close it in the Kite app.', goTo: 'connect' });
    }
    if (holding && this.addressWrong()) {
      out.push({ id: 'ADDRESS_WRONG', tone: 'bad', title: 'Your internet address changed while a real trade is open', next: 'Zerodha can refuse orders from this address, also the one that closes the trade. Close it yourself in the Kite app. The address is checked again every minute.' });
    }
    const failed = this.mode === 'LIVE' ? this.liveChecks().find((c) => !c.pass && c.id !== 'L6') : undefined;
    if (failed) out.push({ id: 'LIVE_BLOCKED', tone: 'warn', title: 'LIVE cannot open new trades', next: `${failed.id} ${failed.name}: ${failed.detail}`, goTo: 'settings' });
    return out;
  }
  private priceConditions(): Condition[] {
    const now = this.now();
    const day = this.today();
    const { feed } = this;
    if (day.kind === 'CLOSED') return [{ id: 'MARKET_CLOSED', tone: 'info', title: `The market is closed today: ${day.why}`, next: 'Nothing trades today. The next trading day starts at 09:15 IST.' }];
    if (day.kind === 'UNKNOWN') return [{ id: 'DAY_UNKNOWN', tone: 'warn', title: 'It is not known whether today is a trading day', next: `${day.why}. Nothing trades until that is fixed on the server.`, goTo: 'connect' }];
    const out: Condition[] = [];
    if (!this.kite?.session.accessToken()) out.push({ id: 'NEEDS_LOGIN', tone: 'warn', title: 'Log in to Zerodha to start today', next: 'Zerodha ends the session at 06:00 IST every day. Without a login there are no live prices and no new trades.', goTo: 'connect' });
    else if (feed?.trouble()) out.push({ id: 'FEED_PROBLEM', tone: 'warn', title: 'Live prices did not start', next: `${feed.trouble()}. No new trade starts until this works. The app tries again every 30 seconds.` });
    else if (feed?.stale()) {
      const holds = this.engine.live().length === 0 ? '' : this.mode === 'LIVE' ? ' Your stop-loss order rests at Zerodha and does not need this app.' : ' The open PAPER trade waits for the next price.';
      out.push({ id: 'DATA_STALE', tone: 'warn', title: 'Live prices have stopped', next: `No new trade starts until they return. The app is reconnecting by itself.${holds}` });
    }
    const clock = feed?.clockTrouble();
    if (clock) out.push({ id: 'CLOCK_WRONG', tone: 'warn', title: clock, next: 'No new trade starts until it is right. In Windows, open Settings, then Time & language, then Date & time, and press "Sync now".' });
    if (!isSessionOpen(now)) out.push({ id: 'MARKET_CLOSED', tone: 'info', title: 'The market is closed now', next: 'Trading hours are 09:15 to 15:30 IST.' });
    if (feed && feed.stopped.size > 0) out.push({ id: 'INSTRUMENT_STOPPED', tone: 'warn', title: 'Some instruments are not being traded', next: `${[...feed.stopped.values()].join('. ')}.` });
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
    const limits = replay ? this.strategy.paper_limits : this.mode === 'LIVE' ? this.settings.live : this.settings.paper;
    const capital = toPaise(limits.capital_rupees ?? 0);
    const status = engine.agentStatus();
    const live = engine.live();
    const told = !replay && (this.saved.strategy.both || [...live, ...closed].some((p) => p.byIndex) || new Set([...live, ...closed].map((p) => this.setOf(p))).size > 1);
    const set = (p: Position) => (told ? this.setOf(p) : null);
    return {
      mode: this.mode,
      label: LABELS[this.mode],
      now: engineNow,
      period: replay ? 'This replay' : 'Today',
      numbers: {
        // Realised only, so it moves only when a trade closes and the feed says why.
        balance: capital + closedAll.reduce((n, p) => n + (p.net ?? 0), 0),
        trades: closed.length + live.filter((p) => p.filledQty > 0).length,
        wins: closed.filter((p) => p.net! > 0).length,
        losses: closed.filter((p) => p.net! < 0).length,
      },
      limits: {
        net: engine.dayPnl(day), floor: lossFloor(capital, limits.max_daily_loss_pct ?? 0),
        trades: all.filter((p) => p.day === day && p.state !== 'NOT_FILLED').length, maxTrades: limits.max_trades_per_day ?? 0,
      },
      peak: peakUse([...closed, ...live]),
      flow: this.flowCounts(replay ? undefined : day),
      watching: this.watching(),
      marks: this.marks(),
      watchlist: replay ? 1 : this.settings.watchlist.indices.length + this.settings.watchlist.stocks.length,
      kill: engine.kill(),
      conditions: this.conditions(),
      agents: AGENT_INFO.map(([id, name, job]) => ({ id, name, job, ...(id === 'EXPLAINER' ? this.explainer.status() : status[id]) })),
      open: live.map((p) => {
        const pnl = engine.openPnl(p);
        return {
          id: p.id, symbol: p.instrument.symbol, direction: p.direction, side: p.side, state: p.state, qty: p.filledQty || p.plannedQty,
          entry: p.entryPaise, stop: p.stopPaise, target: p.targetPaise, last: this.lastPrice(p), ...pnl, set: set(p), ...(p.byIndex ? { byIndex: { name: p.underlying, stop: p.byIndex.stop, target: p.byIndex.target, ...(p.byIndex.trail === undefined ? {} : { moves: true as const }) } } : {}), openedAt: p.openedAt,
          ...(this.timeMachine ? { replay: replayOf(p, this.db, this.now()) } : {}),
        };
      }),
      closed: closed
        .map((p) => ({
          id: p.id, symbol: p.instrument.symbol, direction: p.direction, side: p.side, qty: p.filledQty, entry: p.entryPaise, exit: p.exitPaise!,
          why: p.exitReason!, note: noteOf(p), net: p.net!, set: set(p), openedAt: p.openedAt!, closedAt: p.closedAt!,
        }))
        .reverse(),
      feed: this.db.events(this.mode, FEED_SIZE).map(({ id, ts, agent, text }) => ({ id, ts, agent, text })),
      charts: this.charts(live, closed),
      stockCharts: this.stockCharts(live, closed),
      replay: replay
        ? { index: this.replay.driver.index, total: this.sample.length, running: this.replayLoop !== null, day: this.replay.driver.index > 0 ? istDate(this.sample[this.replay.driver.index - 1]!.ts) : null }
        : null,
    };
  }

  private flowCounts(day?: string): AppState['flow'] {
    const rows = this.db.journal({ mode: this.mode, ...(day && { day }) });
    const blocked = rows.filter((r) => r.kind === 'SKIPPED').length;
    return { signals: rows.filter((r) => r.kind === 'TAKEN').length + blocked, blocked, rows: rows.length };
  }

  /** Worked out from the candles on hand, so it is right after a restart too. The engine never reads this. */
  private watching(): Watching[] {
    if (this.mode === 'REPLAY') {
      const seen = this.sample.slice(0, this.replay.driver.index);
      return seen.length === 0 ? [] : [this.watchLine(SAMPLE.symbol, seen, true, this.strategy.signal)];
    }
    const signal = this.signalConfig();
    const both = this.sideBySide();
    const day = istDate(this.now());
    return (this.feed?.watches ?? []).map((w) => {
      const list = this.feed!.candles.get(w.instrument.id) ?? [];
      const have = this.lines.get(w.underlying);
      if (have?.candles === list && have.settings === this.settings.signal && have.day === day) return have.line;
      const of = (s: SignalConfig) => this.watchLine(w.underlying, list, w.kind === 'STOCK', s);
      const before = this.feed!.before.get(w.instrument.id);
      const long = this.feed!.long.get(w.instrument.id) ?? (list.length > 0 ? list : before?.day === day ? before.candles : []);
      const named = this.namedFor(w).filter((r) => list.length > 0 || (opensWith(r) && long.length > 0)).map((r) => `${r.name}: ${checkNamed(long, r, w.underlying, day, this.db.getKv<string>(openingKey(r.id, w.underlying)) === day).waiting}`);
      // The default set speaks for both until there are candles.
      const line = both.length === 0 || list.length === 0 ? of(signal) : { ...of(signal), text: both.toReversed().map((s) => `${s.name[0]!.toUpperCase()}${s.name.slice(1)} rules: ${of(s.signal).text}`).join('. ') };
      if (this.namedOnly) Object.assign(line, { lean: null, text: named.length > 0 ? named.join('. ') : 'Not traded: only the named strategy is on' });
      else if (named.length > 0) line.text = `${line.text}. ${named.join('. ')}`;
      this.lines.set(w.underlying, { day, candles: list, settings: this.settings.signal, line });
      return line;
    });
  }
  private watchLine(name: string, candles: Candle[], useVwap: boolean, cfg: SignalConfig): Watching {
    const row = scan(candles, useVwap, cfg).at(-1);
    if (!row) return { name, ts: null, close: null, lean: null, text: 'Waiting for the first candles' };
    const base = { name, ts: row.ts, close: row.close };
    const w = waitingFor(row, row.close / 100, useVwap, cfg);
    if (!w) return { ...base, lean: null, text: 'Not enough candles yet for the averages' };
    if (row.signal !== 'NONE') return { ...base, lean: w.lean, text: `${row.signal} signal on this candle` };
    if (w.missing.length > 0) return { ...base, lean: w.lean, text: `No ${w.lean} signal: ${w.missing.join(', ')}` };
    return { ...base, lean: w.lean, text: `The ${w.lean} rules are met, but a signal needs a fresh start between ${cfg.entry_from} and ${cfg.entry_to}` };
  }

  private lastPrice(p: Position): number | null {
    return (this.mode === 'REPLAY' ? this.replay.market.quote() : this.feed?.quote(p.instrument.id))?.ltp ?? null;
  }

  /** Display only. Open trades come first, or else the last one traded. Then every watched index. */
  private charts(live: Position[], closed: Position[]): ChartData[] {
    if (this.mode === 'REPLAY') {
      const seen = this.sample.slice(0, this.replay.driver.index);
      return seen.length === 0 ? [] : [this.chartOf(SAMPLE.symbol, SAMPLE, seen, seen, live, closed)];
    }
    const { feed } = this;
    const titles = new Map<Instrument, string>();
    const add = (i: Instrument, title: string): void => {
      if (![...titles.keys()].some((x) => x.id === i.id)) titles.set(i, title);
    };
    for (const p of live) add(p.instrument, p.instrument.symbol);
    const last = closed.at(-1)?.instrument;
    // After a restart the candles of a finished contract are gone, and an empty chart would stay empty.
    if (live.length === 0 && last && feed?.candles.has(last.id)) add(last, last.symbol);
    for (const w of feed?.watches ?? []) if (w.kind === 'INDEX') add(w.instrument, w.underlying);
    return [...titles].map(([i, title]) => this.feedChart(title, i, live, closed));
  }
  /** Every watched stock, for the picker. One in a trade is here too, so the list has no gaps. */
  private stockCharts(live: Position[], closed: Position[]): ChartData[] {
    const { feed } = this;
    if (this.mode === 'REPLAY' || !feed) return [];
    return feed.watches.filter((w) => w.kind === 'STOCK').map((w) => this.feedChart(w.underlying, w.instrument, live, closed));
  }
  private feedChart(title: string, i: Instrument, live: Position[], closed: Position[]): ChartData {
    const all = this.feed?.candles.get(i.id) ?? [];
    return this.chartOf(title, i, all, this.todaysCandles(all), live, closed);
  }
  /** `seen` is the end of `all`. The averages need the days before it too. */
  private chartOf(title: string, i: Instrument, all: Candle[], seen: Candle[], live: Position[], closed: Position[]): ChartData {
    const p = live.find((x) => x.instrument.symbol === i.symbol);
    // A fill at a candle's close belongs to that candle, so step back a moment before rounding.
    const candleOf = (ts: number) => seen.findLast((c) => c.ts < ts)?.ts ?? seen[0]!.ts;
    const traded = seen.length === 0 ? [] : [...closed, ...live].filter((x) => x.instrument.symbol === i.symbol);
    const marks: ChartData['marks'] = traded.flatMap((x) => [
      ...(x.openedAt ? [{ ts: candleOf(x.openedAt), side: x.side, exit: false }] : []),
      ...(x.closedAt ? [{ ts: candleOf(x.closedAt), side: x.side === 'BUY' ? ('SELL' as const) : ('BUY' as const), exit: true }] : []),
    ]);
    return {
      symbol: title,
      candles: seen.map(({ ts, open, high, low, close }) => ({ ts, open, high, low, close })),
      levels: p ? { entry: p.entryPaise, stop: p.stopPaise, target: p.targetPaise } : null,
      marks: marks.sort((a, b) => a.ts - b.ts),
      averages: this.mode === 'REPLAY' || this.feed?.watches.some((w) => w.instrument.id === i.id) ? this.averages(all, seen.length) : null,
    };
  }

  private averages(all: Candle[], last: number): ChartData['averages'] {
    const { ema_fast, ema_slow } = this.mode === 'REPLAY' ? this.strategy.signal : this.signalConfig();
    const closes = all.map((c) => c.close);
    const line = (n: number) => ({ n, at: ema(closes, n).slice(all.length - last).map((v) => (v === null ? null : Math.round(v))) });
    return { fast: line(ema_fast), slow: line(ema_slow) };
  }

  private todaysCandles(list: Candle[] = []): Candle[] {
    const day = istDate(this.now());
    const today = list.filter((c) => istDate(c.ts) === day);
    return today.length > 0 ? today : list;
  }

  currentMode(): { mode: Mode; label: string } {
    return { mode: this.mode, label: LABELS[this.mode] };
  }

  private resultsOf(mode: Mode): ModeResults {
    const closed = this.closedPositions(mode).sort((a, b) => a.closedAt! - b.closedAt!);
    const trades = closed.map((p) => ({ ...closedTrade(p), ...(mode !== 'REPLAY' ? { set: this.setOf(p) } : {}) }));
    const list = closed.map((p, i) => ({ set: mode !== 'REPLAY' ? this.setOf(p) : null, ts: trades[i]!.closedAt, symbol: p.instrument.symbol, reason: trades[i]!.reason, net: trades[i]!.net, note: noteOf(p), booked: p.exitReason === 'PROFIT_CHECK' ? { leftAlone: this.leftAlone(p) } : null }));
    const ofSet = (set: string) => summarise(trades.filter((_, i) => list[i]!.set === set));
    const sets = list.some((t) => t.set === 'tuned') ? { sets: { default: ofSet('default'), tuned: ofSet('tuned') } } : {};
    const named = this.strategySets.named.map(({ rules: { name } }) => ({ name, results: ofSet(name) })).filter((n) => n.results.trades > 0);
    return { ...summarise(trades), splits: splits(trades), list, ...sets, ...(named.length > 0 ? { named } : {}) };
  }
  /** O15 item 8. In paise after charges, or null while it is not known. */
  private leftAlone(p: Position): number | null {
    // A closed trade never changes, and neither do its candles.
    const known = this.alone.get(p.id);
    if (known !== undefined) return known;
    const candles = this.db.candles(p.underlying).filter((c) => c.ts > p.createdAt - WARM_UP_MS && istDate(c.ts) <= p.day);
    const price = leftAlonePrice({ ...p, closedAt: p.closedAt! }, candles);
    if (price === null) return null;
    const executed: ExecutedOrder[] = [{ side: p.side, qty: p.filledQty, pricePaise: p.entryPaise }, { side: opposite(p.side), qty: p.filledQty, pricePaise: price }];
    const net = grossPnl(executed) - computeCharges(executed, 'STOCK', p.instrument.exchange, this.charges).total;
    this.alone.set(p.id, net);
    return net;
  }
  private closedPositions(mode: Mode): Position[] {
    return this.db.positions(mode).filter((p) => p.state === 'CLOSED');
  }
  /** O12 */
  private withSure(mode: 'PAPER' | 'LIVE'): ResultsPage['paper'] {
    const trades = this.closedPositions(mode).map(closedTrade);
    const of = (kind?: SplitTrade['kind']) => howSure(trades.filter((t) => !kind || t.kind === kind).map((t) => t.net));
    return { ...this.resultsOf(mode), sure: { all: of(), options: of('OPTION'), stocks: of('STOCK') } };
  }
  results(): ResultsPage {
    return { paper: this.withSure('PAPER'), live: this.withSure('LIVE'), replay: this.resultsOf('REPLAY') };
  }

  private chargesStatus(): FileStatus {
    const missing = missingCharges(this.charges);
    return missing.length === 0
      ? { ok: true, text: `Filled in, checked on ${dayWords(this.charges.verified_on!)}.`, missing }
      : { ok: false, text: 'Not filled in. PAPER and LIVE cannot start. Fill config/charges.json on the server from zerodha.com/charges, then restart.', missing };
  }
  private holidaysStatus(): FileStatus {
    const today = dayStatus(this.now(), this.holidays);
    if (!this.holidays.verified_on) return { ok: false, text: 'Not filled in, so every weekday is unknown and nothing trades. Fill config/holidays.json on the server from the NSE and BSE lists, then restart.', missing: [] };
    const covers = `Covers ${dayWords(this.holidays.covers_from!)} to ${dayWords(this.holidays.covers_to!)}.`;
    return { ok: today.kind !== 'UNKNOWN', text: `${covers} Today: ${today.kind === 'TRADING' ? 'trading day' : today.why}.`, missing: [] };
  }

  private ipStatus(): ConnectState['staticIp'] {
    const recorded = this.settings.server.static_ip;
    const check = this.db.getKv<{ ip: string; ts: number }>(IP_CHECK_KEY);
    if (!check) return { recorded, ok: null, text: 'Not checked yet. Only LIVE needs a static IP.' };
    const seen = `The server used ${check.ip} on ${shortTime(check.ts)} IST`;
    if (!recorded) return { recorded, ok: null, text: `${seen}. Enter your static IP to compare. Only LIVE needs it.` };
    return check.ip === recorded ? { recorded, ok: true, text: `${seen}, the same as yours.` } : { recorded, ok: false, text: `${seen}, but you entered ${recorded}. PAPER still works. LIVE would not.` };
  }

  connect(): ConnectState {
    const info = this.kite?.session.info() ?? null;
    const { feed } = this;
    return {
      kite: {
        configured: this.kite !== null, loggedIn: info !== null, userMasked: info?.userMasked ?? null, expiresAt: info?.expiresAt ?? null,
        text: !this.kite ? 'KITE_API_KEY and KITE_API_SECRET are not set on the server.' : info ? `Logged in as ${info.userMasked}. The session ends on ${shortTime(info.expiresAt)} IST.` : 'Log in once every trading day.',
      },
      staticIp: this.ipStatus(),
      charges: this.chargesStatus(),
      holidays: this.holidaysStatus(),
      feed: this.mode !== 'REPLAY' && feed ? { ok: feed.connected, text: `${feed.statusText()}.`, stopped: [...feed.stopped.values()] } : { ok: null, text: 'Live prices are off in REPLAY.', stopped: [] },
      backup: this.backup.status(),
    };
  }
}
