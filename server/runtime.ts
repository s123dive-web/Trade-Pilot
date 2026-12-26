// Holds the running mode: builds the engine, plays the sample days, and answers what the screens ask.
import { isIP } from 'node:net';
import { ClaudeClient, type AiClient } from '../ai/client.ts';
import { DAILY_CEILING, Explainer, summaryKey, type DaySummary } from '../ai/explainer.ts';
import { missingCharges } from '../core/costs.ts';
import { toPaise } from '../core/money.ts';
import { dayText } from '../core/reasons.ts';
import { summarise } from '../core/results.ts';
import { dayStatus, SESSION_CLOSE, isSessionOpen, istDate, istDateTime, istMsOfDay, MINUTE, type DayStatus, type HolidayFile } from '../core/time.ts';
import type { Candle, Mode } from '../core/types.ts';
import { KiteApi, KiteError } from '../brokers/kite/api.ts';
import { PaperBroker } from '../brokers/paper.ts';
import { ReplayBroker } from '../brokers/replay.ts';
import { Engine, KILL_KEY, type KillState } from '../engine/engine.ts';
import { ReplayClock, ReplayDriver, ReplayMarket, SAMPLE } from '../engine/replay-driver.ts';
import type { Agent, EngineConfig, JournalRow, Position } from '../engine/types.ts';
import type { AiInfo, AppState, ChartData, Condition, ConnectState, FileStatus, ModeAnswer, ResultsPage, SettingErrors, Settings } from './api-types.ts';
import { loadCharges, loadHolidays, loadReplayCharges, loadSampleCandles, loadStrategy, type StrategyFile } from './config.ts';
import type { Db } from './db.ts';
import type { Env } from './env.ts';
import { KiteSession } from './kite-session.ts';
import { log } from './log.ts';
import { PaperFeed } from './paper-feed.ts';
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
const IP_CHECK_KEY = 'ip-check';
const FEED_SIZE = 40;

interface ReplayRig {
  engine: Engine;
  driver: ReplayDriver;
  clock: ReplayClock;
  market: ReplayMarket;
}

interface PaperRig {
  engine: Engine;
  feed: PaperFeed | null;
}

export interface RuntimeDeps {
  env: Env;
  db: Db;
  now?: () => number;
  charges?: ReturnType<typeof loadCharges>;
  holidays?: HolidayFile;
  /** Tests pass a stand-in. null means no key. */
  ai?: AiClient | null;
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
  /** null while config/charges.json is not filled in (U3). */
  private readonly paper: PaperRig | null;
  private readonly kite: { api: KiteApi; session: KiteSession } | null;
  private clock: NodeJS.Timeout | undefined;
  private readonly ai: AiClient | null;
  readonly explainer: Explainer;

  constructor(d: RuntimeDeps) {
    this.env = d.env;
    this.db = d.db;
    this.now = d.now ?? Date.now;
    this.strategy = loadStrategy();
    this.charges = d.charges ?? loadCharges();
    this.holidays = d.holidays ?? loadHolidays();
    this.settings = loadSettings(d.db, this.strategy);
    this.mode = d.db.getKv<Mode>(MODE_KEY) ?? 'REPLAY';
    this.ai = d.ai !== undefined ? d.ai : d.env.anthropicKey ? new ClaudeClient({ apiKey: d.env.anthropicKey }) : null;
    this.explainer = new Explainer({ store: d.db, client: this.ai, settings: () => this.settings.ai, now: this.now, onChange: this.changed, onError: (err) => log('explainer', 'AI call failed', err) });
    const { kiteApiKey, kiteApiSecret, kiteApiRoot, kiteLoginUrl, dataKey } = d.env;
    if (kiteApiKey && kiteApiSecret) {
      const api = new KiteApi({ root: kiteApiRoot, apiKey: kiteApiKey });
      this.kite = { api, session: new KiteSession({ store: d.db, api, apiSecret: kiteApiSecret, dataKey, loginUrl: kiteLoginUrl, now: this.now }) };
    } else this.kite = null;
    this.paper = missingCharges(this.charges).length > 0 ? null : this.buildPaper();
    if (!this.paper && this.mode !== 'REPLAY') this.mode = 'REPLAY';
    this.replay = this.buildReplay(d.db.getKv<number>(REPLAY_INDEX_KEY) ?? 0);
  }

  /** Call once after construction. Recovers open work before anything else (O6 Restart). */
  async start(): Promise<void> {
    await this.replay.engine.recover();
    await this.paper?.engine.recover();
    this.clock = setInterval(() => this.second(), 1000);
    // A replay that a restart cut short goes on by itself.
    if (this.mode === 'REPLAY' && this.replay.driver.index > 0 && !this.replay.driver.done) this.playReplay();
  }
  async stop(): Promise<void> {
    clearInterval(this.clock);
    this.explainer.clear();
    this.replayStop = true;
    await this.replayLoop;
    await this.settle();
    this.paper?.feed?.stop();
  }
  /** Resolves when the PAPER work started so far is done. */
  async settle(): Promise<void> {
    await this.paper?.feed?.idle();
    await this.paper?.engine.idle();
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
    this.explainer.clear();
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
      if (driver.done) for (const day of this.db.journalFacets('REPLAY').days.toReversed()) this.summariseDay('REPLAY', day);
      this.replayLoop = null;
      this.changed();
    })();
  }

  // ---- PAPER: live prices, virtual money ----

  private buildPaper(): PaperRig {
    const broker = new PaperBroker(this.db, this.now);
    const holder: { feed: PaperFeed | null } = { feed: null };
    const engine = new Engine({
      mode: 'PAPER', store: this.db, broker, simTick: (id, q) => broker.onTick(id, q), now: this.now, sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
      market: {
        quote: (id) => holder.feed?.quote(id) ?? null,
        ensureQuote: async (i) => holder.feed?.ensureQuote(i) ?? null,
        options: () => holder.feed?.options() ?? [],
      },
      cfg: (): EngineConfig => ({
        signal: { ...this.settings.signal, square_off: this.strategy.signal.square_off }, gates: this.strategy.gates, execution: this.strategy.execution, limits: this.settings.paper, charges: this.charges,
      }),
      status: () => ({ sessionValid: this.kite?.session.accessToken() != null, dayStatus: this.today() }),
      onChange: this.changed, onJournal: (row) => this.onJournal(row), onError: (where, err) => log(`engine PAPER ${where}`, 'step failed', err),
    });
    if (this.kite) {
      const { api, session } = this.kite;
      holder.feed = new PaperFeed({
        api, wsRoot: this.env.kiteWsRoot, store: this.db, now: this.now, accessToken: () => session.accessToken(), isTradingDay: () => this.today().kind === 'TRADING',
        want: () => ({ ...this.settings.watchlist, warmupDays: this.settings.signal.warmup_trading_days }),
        held: () => engine.live().map((p) => p.instrument),
        onTick: (id, q) => {
          void engine.onTick(id, q);
          this.changed();
        },
        onCandles: (w, candles) => void engine.onCandles(w, candles),
        onRefused: () => {
          session.forget();
          this.note('PAPER', 'Zerodha refused the session. Log in again on the Connect screen. If it happens again, check that the Kite app has live data.');
        },
        onChange: this.changed, say: (text) => this.note('PAPER', text),
      });
    }
    return { engine, get feed() { return holder.feed; } };
  }

  /** Runs once a second. */
  second(): void {
    if (this.kite?.session.expire()) this.note('PAPER', 'The Zerodha session ended at 06:00, as it does every day. Log in again to continue.');
    if (!this.paper) return;
    // PAPER cannot be left while a trade is open, so REPLAY never needs live prices.
    if (this.mode === 'PAPER') this.paper.feed?.second();
    else this.paper.feed?.stop();
    void this.paper.engine.onTimer();
    const day = istDate(this.now());
    if (this.mode === 'PAPER' && istMsOfDay(this.now()) >= SESSION_CLOSE * MINUTE && !this.db.getKv(summaryKey('PAPER', day))) this.summariseDay('PAPER', day);
  }
  private today(): DayStatus {
    return dayStatus(this.now(), this.holidays);
  }
  private note(mode: Mode, text: string): void {
    this.db.addEvent({ mode, ts: this.now(), agent: 'SCANNER', text });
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
      if (r.ok) this.note('PAPER', 'Logged in to Zerodha for today');
      return r;
    } catch (err) {
      if (!(err instanceof KiteError)) throw err;
      return { ok: false, why: err.kind === 'NETWORK' ? 'Zerodha did not answer.' : `Zerodha said no: ${err.message}.` };
    }
  }
  async kiteLogout(): Promise<ModeAnswer> {
    if (this.paper && this.paper.engine.live().length > 0) return { ok: false, why: 'A PAPER position is open and needs live prices. Wait until it closes, or press the kill switch.' };
    const token = this.kite?.session.accessToken();
    this.kite?.session.forget();
    // Our copy is gone either way. Kite's copy dies by itself at 06:00.
    if (token) await this.kite!.api.logout(token).catch(() => undefined);
    this.note('PAPER', 'Logged out of Zerodha');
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
    return this.mode === 'PAPER' ? this.paper!.engine : this.replay.engine;
  }

  async switchMode(mode: string): Promise<ModeAnswer> {
    if (mode === 'REPLAY') {
      if (this.paper && this.paper.engine.live().length > 0) return { ok: false, why: 'A PAPER position is open. Wait until it closes, or press the kill switch, then switch.' };
      this.setMode('REPLAY');
      await this.restartReplay();
      return { ok: true };
    }
    if (mode === 'PAPER') {
      if (!this.paper) return { ok: false, why: 'PAPER cannot start: config/charges.json is not filled in. The Connect screen lists what is missing.' };
      if (!this.kite) return { ok: false, why: 'PAPER needs live prices, and KITE_API_KEY and KITE_API_SECRET are not set on the server.' };
      this.replayStop = true;
      await this.replayLoop;
      this.setMode('PAPER');
      this.second();
      return { ok: true };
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
      if (section === 'watchlist') this.paper?.feed?.reload();
      this.db.addEvent({ mode: this.mode, ts: this.now(), agent: 'LOGGER', text: `The owner changed the ${section} settings` });
      this.changed();
    }
    return r;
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
    if (kill?.on) out.push({ id: 'KILL_ON', tone: 'bad', title: `Kill switch on: ${kill.why}`, next: 'Open positions are being closed and no new trade can start. Turn it off when you are ready.' });
    const engineDay = istDate(this.mode === 'REPLAY' ? this.replay.clock.now() : this.now());
    if (this.engine.dayLossBreached(engineDay)) out.push({ id: 'DAY_LOSS', tone: 'bad', title: 'Daily loss limit reached', next: 'Everything was closed. New trades can start on the next trading day.' });
    if (!this.paper && this.db.livePositions('PAPER').length > 0) {
      out.push({ id: 'CHARGES_MISSING', tone: 'bad', title: 'PAPER is stopped with a position open', next: 'config/charges.json is no longer filled in. Fill it and restart, and the position will be closed.', goTo: 'connect' });
    }
    if (this.mode === 'PAPER') out.push(...this.paperConditions());
    return out;
  }
  private paperConditions(): Condition[] {
    const now = this.now();
    const day = this.today();
    const feed = this.paper!.feed;
    if (day.kind === 'CLOSED') return [{ id: 'MARKET_CLOSED', tone: 'info', title: `The market is closed today: ${day.why}`, next: 'Nothing trades today. The next trading day starts at 09:15 IST.' }];
    if (day.kind === 'UNKNOWN') return [{ id: 'DAY_UNKNOWN', tone: 'warn', title: 'It is not known whether today is a trading day', next: `${day.why}. Nothing trades until that is fixed on the server.`, goTo: 'connect' }];
    const out: Condition[] = [];
    if (!this.kite?.session.accessToken()) out.push({ id: 'NEEDS_LOGIN', tone: 'warn', title: 'Log in to Zerodha to start today', next: 'The session ends at 06:00 IST every day. Without it there are no live prices and no new trades.', goTo: 'connect' });
    else if (feed?.stale()) out.push({ id: 'DATA_STALE', tone: 'warn', title: 'Live prices have stopped', next: 'No new trade starts until they return. The app is reconnecting by itself.' });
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
      agents: AGENT_INFO.map(([id, name, job]) => ({ id, name, job, ...(id === 'EXPLAINER' ? this.explainer.status() : status[id]) })),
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

  private lastPrice(p: Position): number | null {
    return (this.mode === 'PAPER' ? this.paper!.feed?.quote(p.instrument.id) : this.replay.market.quote())?.ltp ?? null;
  }

  private chart(live: Position[], closed: Position[]): ChartData | null {
    const p = live[0];
    const feed = this.mode === 'PAPER' ? this.paper!.feed : null;
    // The instrument in trade, then the last one traded, then the first one watched.
    const shown = p?.instrument ?? closed.at(-1)?.instrument ?? feed?.watches[0]?.instrument;
    const seen = this.mode === 'PAPER' ? this.todaysCandles(shown ? feed?.candles.get(shown.id) : undefined) : this.sample.slice(0, this.replay.driver.index);
    if (seen.length === 0) return null;
    const symbol = this.mode === 'PAPER' ? shown!.symbol : SAMPLE.symbol;
    // A fill at a candle's close belongs to that candle, so step back a moment before rounding.
    const candleOf = (ts: number) => seen.findLast((c) => c.ts < ts)?.ts ?? seen[0]!.ts;
    const marks: ChartData['marks'] = [...closed, ...live].filter((x) => x.instrument.symbol === symbol).flatMap((x) => [
      ...(x.openedAt ? [{ ts: candleOf(x.openedAt), side: x.side, exit: false }] : []),
      ...(x.closedAt ? [{ ts: candleOf(x.closedAt), side: x.side === 'BUY' ? ('SELL' as const) : ('BUY' as const), exit: true }] : []),
    ]);
    return {
      symbol,
      candles: seen.map(({ ts, open, high, low, close }) => ({ ts, open, high, low, close })),
      levels: p ? { entry: p.entryPaise, stop: p.stopPaise, target: p.targetPaise } : null,
      marks: marks.sort((a, b) => a.ts - b.ts),
    };
  }

  private todaysCandles(list: Candle[] = []): Candle[] {
    const day = istDate(this.now());
    const today = list.filter((c) => istDate(c.ts) === day);
    return today.length > 0 ? today : list;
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

  private ipStatus(): ConnectState['staticIp'] {
    const recorded = this.settings.server.static_ip;
    const check = this.db.getKv<{ ip: string; ts: number }>(IP_CHECK_KEY);
    if (!check) return { recorded, ok: null, text: 'Not checked yet. Only LIVE needs a static IP.' };
    const seen = `The server used ${check.ip} on ${istDateTime(check.ts)} IST`;
    if (!recorded) return { recorded, ok: null, text: `${seen}. Enter your static IP to compare. Only LIVE needs it.` };
    return check.ip === recorded ? { recorded, ok: true, text: `${seen}, the same as yours.` } : { recorded, ok: false, text: `${seen}, but you entered ${recorded}. PAPER still works. LIVE would not.` };
  }

  connect(): ConnectState {
    const info = this.kite?.session.info() ?? null;
    const feed = this.paper?.feed ?? null;
    return {
      kite: {
        configured: this.kite !== null, loggedIn: info !== null, userMasked: info?.userMasked ?? null, expiresAt: info?.expiresAt ?? null,
        text: !this.kite ? 'KITE_API_KEY and KITE_API_SECRET are not set on the server.' : info ? `Logged in as ${info.userMasked}. The session ends ${istDateTime(info.expiresAt)} IST.` : 'Log in once every trading day.',
      },
      staticIp: this.ipStatus(),
      charges: this.chargesStatus(),
      holidays: this.holidaysStatus(),
      feed: this.mode === 'PAPER' && feed ? { ok: feed.connected, text: `${feed.statusText()}.`, stopped: [...feed.stopped.values()] } : { ok: null, text: 'Live prices are off in REPLAY.', stopped: [] },
    };
  }
}
