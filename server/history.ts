// O16, "Paper on historical data": saves past prices after the market has closed, and plays them through the PAPER engine.
// It holds back while the market is open, so it never takes Zerodha requests or computer time from real checks.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { profitFactor } from '../core/results.ts';
import { DAY, istMsOfDay, istWeekday, MINUTE } from '../core/time.ts';
import { KiteError, type KiteApi } from '../brokers/kite/api.ts';
import type { HistoryLongPage, HistoryPage, HistoryResult, HistoryRun, HistoryUsed, ModeAnswer } from './api-types.ts';
import { loadPastExpiries } from './config.ts';
import { saveHistory, windowDays } from './history-save.ts';
import { HistoryStore } from './history-store.ts';
import type { HistoryAnswer, HistoryJobInput } from './history-worker.ts';

const QUIET_FROM = (15 * 60 + 45) * MINUTE;
const QUIET_TO = 9 * 60 * MINUTE;
const RETRY_MS = 10 * MINUTE;

/** The longer run lies beside history.db, where scripts/play-history.ts --out data/history-180 writes it (D89). */
const LONG_RUN = join('history-180', 'result.json');
/** So the page stays quick on a phone. The totals still count every trade. */
const LONG_TRADES = 200;

/** The file comes from outside the app, so its shape is checked before the page draws it (N6). */
function isResult(v: unknown): v is HistoryResult {
  const r = v as HistoryResult | null;
  const day = (d: unknown) => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d);
  const whole = (...n: unknown[]) => n.every((x) => Number.isSafeInteger(x));
  return typeof r === 'object' && r !== null && whole(r.ranAt) && Array.isArray(r.days) && r.days.length > 0 && r.days.every(day)
    && Array.isArray(r.noPrice) && r.noPrice.every((x) => typeof x.underlying === 'string' && day(x.day) && whole(x.signals))
    && Array.isArray(r.notChecked) && r.notChecked.every((x) => typeof x.underlying === 'string' && day(x.day))
    && Array.isArray(r.used?.sets) && r.used.sets.length > 0 && r.used.sets.every((s) => (s.name === 'default' || s.name === 'tuned') && typeof s.signal === 'object' && whole(s.limits?.capital_rupees))
    && Array.isArray(r.used.watchlist?.indices) && Array.isArray(r.used.watchlist.stocks) && typeof r.used.tests === 'object' && typeof r.used.halfSpreadPct === 'object'
    && Array.isArray(r.runs) && r.runs.length > 0 && r.runs.every((x) => ['default', 'tuned', 'both'].includes(x.id) && whole(x.net, x.charges, x.trades, x.wins)
      && Array.isArray(x.kinds) && x.kinds.every((k) => whole(k.net, k.trades, k.wins))
      && Array.isArray(x.days) && x.days.length === r.days.length && x.days.every((d, i) => d.day === r.days[i] && whole(d.trades, d.net))
      && Array.isArray(x.list) && x.list.every((t) => typeof t.symbol === 'string' && whole(t.openedAt, t.closedAt, t.qty, t.entry, t.exit, t.net)));
}

/** A run saved before the profit factor was kept gets it from its trades (D107). */
const withFactor = (x: HistoryRun): HistoryRun => (x.profitFactor !== undefined || x.list.length !== x.trades ? x : { ...x, profitFactor: profitFactor(x.list.map((t) => t.net)) });

export interface HistoryDeps {
  path: string;
  now: () => number;
  api: KiteApi | null;
  accessToken: () => string | null;
  /** The settings as they are now. */
  used: () => HistoryUsed;
  rest: () => HistoryJobInput['rest'];
  onChange: () => void;
  onError: (what: string, err: unknown) => void;
}

/** The market is open on a weekday between these times. A holiday is treated like a market day: waiting then costs nothing. */
export const marketTime = (now: number): boolean => {
  const [t, weekday] = [istMsOfDay(now), istWeekday(now)];
  return weekday !== 0 && weekday !== 6 && t >= QUIET_TO && t < QUIET_FROM;
};
/** The last 15:45 that has passed. */
export const lastClose = (now: number): number => {
  const today = now - istMsOfDay(now) + QUIET_FROM;
  return today <= now ? today : today - DAY;
};

export class History {
  private readonly d: HistoryDeps;
  private readonly store: HistoryStore;
  private state: HistoryPage['state'] = 'IDLE';
  private problem: string | null = null;
  private nextTry = 0;
  private work: Promise<void> = Promise.resolve();
  private worker: Worker | null = null;
  private stopped = false;

  constructor(d: HistoryDeps) {
    this.d = d;
    this.store = new HistoryStore(d.path);
  }

  /** Once a second. Saves the prices of a day once after its close, and plays the days again. It goes by the last result, so prices saved another way are still played. */
  second(): void {
    const now = this.d.now();
    if (this.busy() || marketTime(now) || now < this.nextTry) return;
    if (this.state === 'WAITING') return this.start(true);
    if (!this.d.accessToken() || (this.store.getKv<HistoryResult>('result')?.ranAt ?? 0) >= lastClose(now)) return;
    this.start(false);
  }
  /** The owner asked for a new run. */
  run(): ModeAnswer {
    if (this.busy()) return { ok: true };
    if (!this.d.accessToken() && windowDays(this.store).length === 0) return { ok: false, why: 'No past prices are saved yet. Log in to Zerodha on the Connect page, then press this again.' };
    if (marketTime(this.d.now())) this.set('WAITING');
    else this.start(true);
    return { ok: true };
  }
  page(real: (day: string) => { trades: number; net: number }): HistoryPage {
    const saved = this.store.getKv<HistoryResult>('result');
    const result = saved && { ...saved, runs: saved.runs.map(withFactor) };
    return {
      state: this.state, result, problem: this.problem, loggedIn: this.d.accessToken() !== null,
      changed: result !== null && JSON.stringify(result.used) !== JSON.stringify(this.d.used()),
      real: (result?.days ?? []).map((day) => ({ day, ...real(day) })).filter((r) => r.trades > 0),
    };
  }
  /** The longer run, when there is one. It is only shown: nothing in the app plays it again. */
  longPage(): HistoryLongPage {
    const path = join(dirname(this.d.path), LONG_RUN);
    if (!existsSync(path)) return { result: null, changed: false, problem: null };
    try {
      const result: unknown = JSON.parse(readFileSync(path, 'utf8'));
      if (!isResult(result)) throw new Error('the file does not have the expected shape');
      return {
        result: { ...result, runs: result.runs.map((x) => ({ ...withFactor(x), list: x.list.slice(-LONG_TRADES) })) },
        changed: JSON.stringify(result.used) !== JSON.stringify(this.d.used()), problem: null,
      };
    } catch (err) {
      this.d.onError('the longer run', err);
      return { result: null, changed: false, problem: 'The file with the longer run could not be read. Nothing else is affected. The server log says why.' };
    }
  }
  /** True once its own work after the last close is over, or has to wait for another try. The scan comes after it (O20). */
  settled(): boolean {
    const now = this.d.now();
    return !this.busy() && this.state !== 'WAITING' && (now < this.nextTry || (this.store.getKv<HistoryResult>('result')?.ranAt ?? 0) >= lastClose(now));
  }
  idle(): Promise<void> {
    return this.work;
  }
  async stop(): Promise<void> {
    this.stopped = true;
    await this.worker?.terminate();
    await this.work;
    this.store.close();
  }

  private busy(): boolean {
    return this.state === 'SAVING' || this.state === 'RUNNING';
  }
  private set(state: HistoryPage['state']): void {
    this.state = state;
    this.d.onChange();
  }
  /** asked: the owner pressed the button, so the days are played also when Zerodha gives nothing new. */
  private start(asked: boolean): void {
    this.problem = null;
    this.work = this.job(asked).catch((err: unknown) => {
      if (this.stopped) return;
      this.failed(err);
    }).finally(() => {
      if (!this.stopped) this.set('IDLE');
    });
  }
  private failed(err: unknown): void {
    this.d.onError('past prices', err);
    this.problem = !(err instanceof KiteError) ? 'The past days could not be played. The server log says why. The app tries again in 10 minutes.'
      : err.kind === 'TOKEN' ? 'Zerodha refused the login, so no new prices were saved. Log in again on the Connect page.'
        : `Zerodha did not give the past prices: ${err.message}. The app tries again in 10 minutes.`;
    this.nextTry = this.d.now() + RETRY_MS;
  }
  private async job(asked: boolean): Promise<void> {
    const used = this.d.used();
    const token = this.d.accessToken();
    if (token && this.d.api) {
      this.set('SAVING');
      try {
        const r = await saveHistory({
          api: this.d.api, token, store: this.store, watch: used.watchlist, pastExpiries: loadPastExpiries(), now: this.d.now, say: () => undefined, stop: () => this.stopped,
          sleep: (ms) => new Promise((ok) => setTimeout(ok, ms)),
        });
        if (r.failed.length > 0) this.problem = `Some prices could not be read, so this run is without them: ${r.failed.join('; ')}`;
      } catch (err) {
        if (this.stopped || !asked || windowDays(this.store).length === 0) throw err;
        this.failed(err);
      }
    }
    this.set('RUNNING');
    const answer = await this.play({ path: this.d.path, used, rest: this.d.rest(), now: this.d.now() });
    if (!answer.ok) {
      this.problem = answer.why;
      this.nextTry = this.d.now() + RETRY_MS;
    }
  }
  private play(input: HistoryJobInput): Promise<HistoryAnswer> {
    return new Promise((ok, fail) => {
      const w = new Worker(new URL('./history-worker.ts', import.meta.url), { workerData: input });
      this.worker = w;
      w.once('message', ok);
      w.once('error', fail);
      w.once('exit', () => {
        this.worker = null;
        fail(new Error('the simulation ended without an answer'));
      });
    });
  }
}
