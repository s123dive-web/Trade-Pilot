// Records for judging PAPER and LIVE afterwards (D54): the candles the app used, the result of each open trade minute by minute,
// and the times when nothing was watched. Trading code never reads them, and a fault here never stops a trade.
import { DAY, MINUTE, SESSION_CLOSE, SESSION_OPEN, dayStatus, istDate, istMsOfDay, shortTime, istTime, type HolidayFile } from '../core/time.ts';
import type { Candle, Mode } from '../core/types.ts';
import type { Db, Gap, Mark } from './db.ts';
import { log } from './log.ts';

/** A pause this long between two seconds means the computer slept, or the app hung or was not running. */
export const GAP_MS = MINUTE;
const HEARTBEAT_KEY = 'heartbeat';
const MAX_DAYS = 10;

/** True when the time from `from` to `to` touches the market hours of a trading day. */
export function missedSession(from: number, to: number, holidays: HolidayFile): boolean {
  for (let n = 0, start = from - istMsOfDay(from); n < MAX_DAYS && start < to; n += 1, start += DAY) {
    const open = start + SESSION_OPEN * MINUTE;
    if (dayStatus(open, holidays).kind === 'TRADING' && from < start + SESSION_CLOSE * MINUTE && to > open) return true;
  }
  return false;
}

export function gapText(g: Pick<Gap, 'kind' | 'from' | 'to'>): string {
  const sameDay = istDate(g.from) === istDate(g.to);
  const when = sameDay ? `from ${istTime(g.from)} to ${istTime(g.to)}` : `from ${shortTime(g.from)} to ${shortTime(g.to)}`;
  const what = g.kind === 'ASLEEP' ? 'This computer was asleep, or the app was paused,' : 'The app was not running';
  return `${what} ${when}. No 15-minute checks ran and open trades were not watched in that time`;
}

export type RecordStore = Pick<Db, 'getKv' | 'setKv' | 'saveCandles' | 'lastCandle' | 'addMark' | 'addGap'>;
export interface RecordDeps {
  store: RecordStore;
  holidays: HolidayFile;
  say: (text: string) => void;
}

export class Records {
  private readonly d: RecordDeps;
  private lastSecond: number | null = null;
  private lastMinute = -1;
  /** Name to the newest candle already saved. */
  private readonly saved = new Map<string, number>();
  private failed = false;

  constructor(d: RecordDeps) {
    this.d = d;
  }

  /** Once, when the app starts: was it away during market hours? */
  started(now: number, mode: Mode): void {
    this.safe(() => {
      const last = this.d.store.getKv<number>(HEARTBEAT_KEY);
      if (last !== null) this.gap({ mode, kind: 'STOPPED', from: last, to: now });
      this.lastSecond = now;
    });
  }

  /** Once a second. `open` is asked once a minute. */
  second(now: number, mode: Mode, open: () => Omit<Mark, 'ts'>[]): void {
    this.safe(() => {
      if (this.lastSecond !== null) this.gap({ mode, kind: 'ASLEEP', from: this.lastSecond, to: now });
      this.lastSecond = now;
      const minute = Math.floor(now / MINUTE);
      if (minute === this.lastMinute) return;
      this.lastMinute = minute;
      this.d.store.setKv(HEARTBEAT_KEY, now);
      if (mode !== 'REPLAY') for (const m of open()) this.d.store.addMark({ ...m, ts: now });
    });
  }

  /** The candles the engine is about to use. Only new ones are written. */
  candles(name: string, list: Candle[]): void {
    this.safe(() => {
      const have = this.saved.get(name) ?? this.d.store.lastCandle(name) ?? -1;
      const fresh = list.filter((c) => c.ts > have);
      if (fresh.length > 0) this.d.store.saveCandles(name, fresh);
      this.saved.set(name, Math.max(have, list.at(-1)?.ts ?? -1));
    });
  }

  private gap(g: Gap): void {
    if (g.mode === 'REPLAY' || g.to - g.from <= GAP_MS || !missedSession(g.from, g.to, this.d.holidays)) return;
    this.d.store.addGap(g);
    this.d.say(gapText(g));
  }

  /** Keeping records must never get in the way of trading. The first fault is logged, later ones are not repeated. */
  private safe(work: () => void): void {
    try {
      work();
    } catch (err) {
      if (!this.failed) log('records', 'A record could not be saved', err);
      this.failed = true;
    }
  }
}
