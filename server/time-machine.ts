// O22: keeps one-minute prices of the watched stocks in a file of their own, and has the rest of a trade's day replayed from them.
// It only looks at trades. Nothing waits for it, and it never changes one (S13).
import { Worker } from 'node:worker_threads';
import { evenShare, NOT_A_FORECAST, ONLY_STOCKS, replayText, slotOf, type Replayed } from '../core/timemachine.ts';
import type { ChargesFile } from '../core/costs.ts';
import { DAY, istDate, MINUTE } from '../core/time.ts';
import type { Candle } from '../core/types.ts';
import { KiteError, type KiteApi } from '../brokers/kite/api.ts';
import { readInstruments } from '../brokers/kite/instruments.ts';
import type { Position } from '../engine/types.ts';
import type { Replay } from './api-types.ts';
import type { Db } from './db.ts';
import { patiently, pieces, readable } from './history-save.ts';
import { HistoryStore } from './history-store.ts';
import { marketTime } from './history.ts';
import type { ReplayAnswer, ReplayJob } from './time-machine-worker.ts';

/** 60 market days, with weekends and holidays. */
const DAYS_BACK = 95;
/** Older prices are removed, so the file does not grow. */
const KEEP_DAYS = 120;
/** Trades of the last week are looked at, so one that came while the app was busy still gets its figure. */
const TRADES_BACK_MS = 7 * DAY;
const RETRY_MS = 10 * MINUTE;
const SAVED_KEY = 'saved';

interface Saved {
  at: number;
  upTo: string;
  stocks: string[];
}
/** As kept by position ID. The words are made when a page asks. */
export type StoredReplay = { at: number } & ({ ok: true; slot: number; even: number | null; r: Replayed } | { ok: false; why: string });

export interface TimeMachineDeps {
  path: string;
  db: Pick<Db, 'positionsSince' | 'replayOf' | 'saveReplay'>;
  now: () => number;
  api: Pick<KiteApi, 'candles' | 'instruments'> | null;
  accessToken: () => string | null;
  stocks: () => string[];
  charges: ChargesFile;
  /** The scan is over (O20), so this does not take its requests. */
  free: () => boolean;
  lastMarketDay: () => string | null;
  sleep: (ms: number) => Promise<void>;
  onChange: () => void;
  onError: (what: string, err: unknown) => void;
}

export class TimeMachine {
  private readonly d: TimeMachineDeps;
  private readonly store: HistoryStore;
  private saving: Promise<void> | null = null;
  private playing: Promise<void> | null = null;
  private worker: Worker | null = null;
  private nextTry = 0;
  private stopped = false;
  /** Trades that are settled, so the database is not asked about them every second. */
  private readonly done = new Set<string>();

  constructor(d: TimeMachineDeps) {
    this.d = d;
    this.store = new HistoryStore(d.path);
  }

  /** Once a second. */
  second(): void {
    if (this.stopped) return;
    const now = this.d.now();
    if (!this.saving && !marketTime(now) && now >= this.nextTry && this.d.accessToken() && this.d.api && this.d.free() && this.due()) {
      this.saving = this.save().catch((err: unknown) => {
        if (this.stopped) return;
        this.nextTry = this.d.now() + RETRY_MS;
        if (!(err instanceof Later)) this.d.onError('saving prices', err);
      }).finally(() => {
        this.saving = null;
      });
    }
    if (!this.playing && !this.saving) this.next();
  }
  async idle(): Promise<void> {
    await this.saving;
    await this.playing;
  }
  async stop(): Promise<void> {
    this.stopped = true;
    await this.worker?.terminate();
    await this.idle();
    this.store.close();
  }

  // ---- prices ----

  private due(): boolean {
    const [saved, day, stocks] = [this.store.getKv<Saved>(SAVED_KEY), this.d.lastMarketDay(), this.d.stocks()];
    return day !== null && stocks.length > 0 && (!saved || saved.upTo < day || stocks.some((s) => !saved.stocks.includes(s)));
  }
  private async save(): Promise<void> {
    const { store, d: { now } } = this;
    const api = this.d.api!;
    const [token, upTo, stocks] = [this.d.accessToken()!, this.d.lastMarketDay()!, this.d.stocks()];
    const go = (): void => {
      if (this.stopped || marketTime(now())) throw new Later();
    };
    const ask = <T>(what: () => Promise<T>) => patiently(what, this.d.sleep);
    go();
    const book = readInstruments([await ask(() => api.instruments('NSE', token))], { stocks, indices: [] });
    store.saveContracts([...book.stocks.values()]);
    const first = istDate(now() - DAYS_BACK * DAY);
    let failed = 0;
    for (const i of book.stocks.values()) {
      const newest = store.days(i.id, 'minute').at(-1)?.day;
      const from = newest && newest >= first ? istDate(Date.parse(`${newest}T12:00:00Z`) + DAY) : first;
      if (from > upTo) continue;
      try {
        const byDay = new Map<string, Candle[]>();
        for (const [a, b] of pieces(from, upTo)) {
          go();
          for (const c of readable(await ask(() => api.candles(i.token, `${a} 09:15:00`, `${b} 15:30:00`, token, 'minute')))) {
            const day = istDate(c.ts);
            if (day >= from && day <= upTo) byDay.set(day, [...(byDay.get(day) ?? []), c]);
          }
        }
        // Saved only when every piece is here, so the newest saved day says what is missing.
        for (const [day, bars] of [...byDay].sort(([a], [b]) => (a < b ? -1 : 1))) store.saveBars(i.id, 'minute', day, bars);
      } catch (err) {
        if (!(err instanceof KiteError) || err.kind === 'TOKEN') throw err;
        failed++;
      }
    }
    store.dropBars(istDate(now() - KEEP_DAYS * DAY));
    if (failed > 0) this.nextTry = now() + RETRY_MS;
    else store.setKv(SAVED_KEY, { at: now(), upTo, stocks } satisfies Saved);
  }

  // ---- replays ----

  /** The next filled stock trade with a target that has no figure yet. */
  private next(): void {
    const savedAt = this.store.getKv<Saved>(SAVED_KEY)?.at ?? 0;
    for (const mode of ['LIVE', 'PAPER'] as const) {
      for (const p of this.d.db.positionsSince(mode, this.d.now() - TRADES_BACK_MS)) {
        if (this.done.has(p.id) || p.openedAt === null || p.state === 'ENTRY_PENDING' || !canReplay(p)) continue;
        const have = this.d.db.replayOf(p.id);
        // One that failed gets another try when newer prices were saved since.
        if (have && (have.ok || have.at >= savedAt)) {
          if (have.ok) this.done.add(p.id);
          continue;
        }
        this.playing = this.play(p).catch((err: unknown) => this.d.onError('a replay', err)).finally(() => {
          this.playing = null;
        });
        return;
      }
    }
  }
  private async play(p: Position): Promise<void> {
    const keep = (x: { ok: true; slot: number; even: number | null; r: Replayed } | { ok: false; why: string }): void => {
      this.d.db.saveReplay(p.id, { at: this.d.now(), ...x });
      this.d.onChange();
    };
    const slot = slotOf(p.openedAt!);
    if (slot === null) return keep({ ok: false, why: 'it was filled outside 09:15 to 15:10' });
    const trade = { direction: p.direction, entry: p.entryPaise, stop: p.stopPaise, target: p.targetPaise!, slot };
    try {
      const a = await this.ask({ path: this.d.path, underlying: p.underlying, day: p.day, trade });
      keep(a.ok ? { ok: true, slot, even: evenShare({ ...trade, qty: p.filledQty }, this.d.charges), r: a.r } : { ok: false, why: a.why });
    } catch (err) {
      if (this.stopped) return;
      keep({ ok: false, why: 'the replay stopped with a fault. The server log says more' });
      throw err;
    }
  }
  private ask(job: ReplayJob): Promise<ReplayAnswer> {
    return new Promise((ok, fail) => {
      const w = new Worker(new URL('./time-machine-worker.ts', import.meta.url), { workerData: job });
      this.worker = w;
      w.once('message', ok);
      w.once('error', fail);
      w.once('exit', () => {
        this.worker = null;
        fail(new Error('the replay ended without an answer'));
      });
    });
  }
}

const canReplay = (p: Position): boolean => p.instrument.kind === 'STOCK' && p.targetPaise !== null;
/** What the screens show for one trade, or null when there is nothing to say. */
export function replayOf(p: Position, db: Pick<Db, 'replayOf'>, now: number): Replay | null {
  if (p.mode === 'REPLAY' || p.openedAt === null || p.state === 'ENTRY_PENDING') return null;
  if (!canReplay(p)) return { state: 'NOT', text: ONLY_STOCKS };
  const r = db.replayOf(p.id);
  if (!r) return p.createdAt >= now - TRADES_BACK_MS ? { state: 'WAITING', text: 'The rest of its day is being replayed.' } : null;
  return r.ok ? { state: 'DONE', ...replayText(p.underlying, r.slot, r.r, r.even), after: NOT_A_FORECAST } : { state: 'FAILED', text: `Could not be simulated: ${r.why}.` };
}

/** Not a fault: the market opens, or the app is closing. */
class Later extends Error {}
