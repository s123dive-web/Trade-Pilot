// O20: after each close, reads the daily candles of every NSE stock with futures and keeps the list of those that fit a rule.
// It holds back while the market is open (N11 item 10), and it never trades or changes the watchlist (S13).
import { isLiquid, mostTraded, movedTag, scanCloses, type ScanConfig } from '../core/scan.ts';
import type { DayBreakRules } from '../core/day-break.ts';
import { toPaise } from '../core/money.ts';
import { DAY, istDate, istMsOfDay, MINUTE } from '../core/time.ts';
import type { Candle } from '../core/types.ts';
import { KiteError, type KiteApi, type RawCandle } from '../brokers/kite/api.ts';
import { stocksWithFutures } from '../brokers/kite/instruments.ts';
import type { ModeAnswer, ScanPage, ScanResult } from './api-types.ts';
import type { Db } from './db.ts';
import { patiently } from './history-save.ts';
import { lastClose, marketTime } from './history.ts';

const KEY = 'scan';
const RETRY_MS = 10 * MINUTE;
const LATE_MS = 60 * MINUTE;
/** From here on the candle of today is a finished one. */
const DAY_DONE = (15 * 60 + 45) * MINUTE;

export interface ScannerDeps {
  db: Pick<Db, 'getKv' | 'setKv'>;
  now: () => number;
  api: Pick<KiteApi, 'candles' | 'instruments'> | null;
  accessToken: () => string | null;
  cfg: ScanConfig | null;
  /** The rule of Shraddha 3, or null when its file is broken. Then its two tags are left out. */
  moved: DayBreakRules | null;
  /** The after-close work of O16 is over. */
  free: () => boolean;
  /** The last day whose market has closed, or null when that is not known. */
  lastMarketDay: () => string | null;
  sleep: (ms: number) => Promise<void>;
  onChange: () => void;
  onError: (what: string, err: unknown) => void;
}

const finished = (raw: RawCandle[], now: number): Candle[] => {
  const today = istDate(now);
  return raw.map(([at, open, high, low, close, volume]) => ({ ts: Date.parse(at), open: toPaise(open), high: toPaise(high), low: toPaise(low), close: toPaise(close), volume }))
    .filter((c) => c.close > 0 && c.open > 0 && (istDate(c.ts) < today || (istDate(c.ts) === today && istMsOfDay(now) >= DAY_DONE)));
};

export class Scanner {
  private readonly d: ScannerDeps;
  private state: ScanPage['state'] = 'IDLE';
  private progress: ScanPage['progress'] = null;
  private problem: string | null = null;
  private nextTry = 0;
  private work: Promise<void> = Promise.resolve();
  private stopped = false;

  constructor(d: ScannerDeps) {
    this.d = d;
  }

  /** Once a second. One scan after each close, after the work of O16, or as soon as the owner's own ask can start. */
  second(): void {
    const now = this.d.now();
    if (this.state === 'RUNNING' || marketTime(now) || !this.d.cfg || !this.d.accessToken() || !this.d.free()) return;
    if (this.state !== 'WAITING' && (now < this.nextTry || !this.due(now))) return;
    this.start();
  }
  /** True once the scan of the last close is over, or has to wait for another try. The time machine comes after it (O22). */
  settled(): boolean {
    const now = this.d.now();
    return this.state === 'IDLE' && (!this.d.cfg || now < this.nextTry || !this.due(now));
  }
  /** The last list does not reach the last day that has closed. On a weekend there is nothing new. */
  private due(now: number): boolean {
    const [last, day] = [this.last(), this.d.lastMarketDay()];
    return last === null || (day === null ? last.ranAt < lastClose(now) : last.upTo < day);
  }
  /** "Scan again". */
  run(): ModeAnswer {
    if (!this.d.cfg) return { ok: false, why: BAD_FILE };
    if (this.state !== 'IDLE') return { ok: true };
    if (!this.d.accessToken()) return { ok: false, why: 'Log in to Zerodha on the Connect page first. The scan reads its prices from there.' };
    this.set('WAITING');
    this.second();
    return { ok: true };
  }
  page(): ScanPage {
    const [result, day, now] = [this.last(), this.d.lastMarketDay(), this.d.now()];
    return {
      state: this.state, progress: this.progress, result, old: result !== null && day !== null && result.upTo < day,
      problem: this.d.cfg ? this.problem : BAD_FILE, loggedIn: this.d.accessToken() !== null, marketOpen: marketTime(now),
    };
  }
  idle(): Promise<void> {
    return this.work;
  }
  async stop(): Promise<void> {
    this.stopped = true;
    await this.work;
  }

  private last(): ScanResult | null {
    return this.d.db.getKv<ScanResult>(KEY);
  }
  private set(state: ScanPage['state']): void {
    this.state = state;
    this.d.onChange();
  }
  private start(): void {
    this.problem = null;
    this.progress = null;
    this.set('RUNNING');
    this.work = this.scan().catch((err: unknown) => {
      if (this.stopped) return;
      this.nextTry = this.d.now() + RETRY_MS;
      if (!(err instanceof ScanStop)) this.d.onError('scan', err);
      this.problem = err instanceof ScanStop ? err.message
        : err instanceof KiteError && err.kind === 'TOKEN' ? 'Zerodha refused the login. Log in again on the Connect page.'
          : err instanceof KiteError ? `Zerodha did not give the prices: ${err.message}. The app tries again in 10 minutes.` : 'The scan could not finish. The server log says why. The app tries again in 10 minutes.';
    }).finally(() => {
      this.progress = null;
      if (!this.stopped) this.set('IDLE');
    });
  }
  private async scan(): Promise<void> {
    const { api, cfg, now } = this.d;
    const token = this.d.accessToken();
    if (!api || !cfg || !token) return;
    const ask = <T>(what: () => Promise<T>) => patiently(what, this.d.sleep);
    /** Before every request: not when the app is closing, and not into market hours. */
    const go = (): void => {
      if (this.stopped) throw new Error('stopped');
      if (marketTime(now())) throw new ScanStop('The market opens soon, so the scan stopped. It starts again after the close.');
    };
    go();
    const nse = await ask(() => api.instruments('NSE', token));
    go();
    const list = stocksWithFutures(nse, await ask(() => api.instruments('NFO', token)));
    if (list.length === 0) throw new ScanStop('Zerodha\'s list shows no stock with futures, so nothing was scanned. The app tries again in 10 minutes.');
    const from = istDate(now() - cfg.days_back * DAY);
    const all: { symbol: string; days: Candle[] }[] = [];
    let asked = 0;
    for (const s of list) {
      go();
      this.progress = { read: asked++, of: list.length };
      if (asked % 10 === 1) this.d.onChange();
      try {
        const days = finished(await ask(() => api.candles(s.token, `${from} 00:00:00`, `${istDate(now())} 23:59:59`, token, 'day')), now());
        if (days.length > 0) all.push({ symbol: s.symbol, days });
      } catch (err) {
        if (!(err instanceof KiteError) || err.kind === 'TOKEN') throw err;
      }
    }
    if (all.length === 0) throw new ScanStop('No stock could be read, so the last list stays. The app tries again in 10 minutes.');
    const upTo = all.map((s) => istDate(s.days.at(-1)!.ts)).sort().at(-1)!;
    const result: ScanResult & { rows: (ScanResult['rows'][number] & { volume: number })[] } = { ranAt: now(), upTo, asked: list.length, read: all.length, illiquid: 0, short: 0, scanned: 0, rows: [] };
    for (const { symbol, days } of all) {
      const { ts, close, volume } = days.at(-1)!;
      // A stock without a candle on the newest day was not traded then, so its volume of that day is 0.
      if (!isLiquid({ close, volume: istDate(ts) === upTo ? volume : 0 }, cfg)) {
        result.illiquid++;
        continue;
      }
      const f = scanCloses(days.map((c) => c.close));
      if (!f.scanned) {
        result.short++;
        continue;
      }
      result.scanned++;
      const moved = this.d.moved && movedTag(days, this.d.moved);
      const tags = [...f.tags, ...(moved ? [moved] : [])];
      if (tags.length > 0) result.rows.push({ symbol, close, volume, tags });
    }
    result.rows.sort(mostTraded);
    this.d.db.setKv(KEY, { ...result, rows: result.rows.map(({ symbol, close, tags }) => ({ symbol, close, tags })) } satisfies ScanResult);
    // Zerodha does not have the candle of the last day yet.
    if (this.due(now())) this.nextTry = now() + LATE_MS;
  }
}

const BAD_FILE = 'config/scan.json has a missing or wrong value, so there is no scan and no Moving tag.';
/** A reason for the screen that is not a fault. */
class ScanStop extends Error {}
