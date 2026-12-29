// O16, "Paper on historical data": saves past prices after the market has closed, and plays them through the PAPER engine.
// It holds back while the market is open, so it never takes Zerodha requests or computer time from real checks.
import { Worker } from 'node:worker_threads';
import { DAY, istMsOfDay, istWeekday, MINUTE } from '../core/time.ts';
import { KiteError, type KiteApi } from '../brokers/kite/api.ts';
import type { HistoryPage, HistoryResult, HistoryUsed, ModeAnswer } from './api-types.ts';
import { loadPastExpiries } from './config.ts';
import { saveHistory, windowDays } from './history-save.ts';
import { HistoryStore } from './history-store.ts';
import type { HistoryAnswer, HistoryJobInput } from './history-worker.ts';

const QUIET_FROM = (15 * 60 + 45) * MINUTE;
const QUIET_TO = 9 * 60 * MINUTE;
const RETRY_MS = 10 * MINUTE;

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
const marketTime = (now: number): boolean => {
  const [t, weekday] = [istMsOfDay(now), istWeekday(now)];
  return weekday !== 0 && weekday !== 6 && t >= QUIET_TO && t < QUIET_FROM;
};
/** The last 15:45 that has passed. */
const lastClose = (now: number): number => {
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
    const result = this.store.getKv<HistoryResult>('result');
    return {
      state: this.state, result, problem: this.problem, loggedIn: this.d.accessToken() !== null,
      changed: result !== null && JSON.stringify(result.used) !== JSON.stringify(this.d.used()),
      real: (result?.days ?? []).map((day) => ({ day, ...real(day) })).filter((r) => r.trades > 0),
    };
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
