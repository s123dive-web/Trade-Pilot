// A daily copy of the database (D58), so the PAPER history survives a damaged or deleted file. A fault here never stops a trade.
import { chmodSync, mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { DAY, MINUTE, SESSION_CLOSE, istDate, istMsOfDay, shortTime } from '../core/time.ts';
import type { Db } from './db.ts';
import type { FileStatus } from './api-types.ts';
import { log } from './log.ts';

export const KEEP_COPIES = 30;
/** After the close, when the last trades of the day are written. */
const FROM = (SESSION_CLOSE + 5) * MINUTE;
const RETRY_MS = 10 * MINUTE;
const KEY = 'backup';
const NAME = /^tradepilot-\d{4}-\d{2}-\d{2}\.db$/;

interface Last {
  /** The trading day this copy is complete for. */
  covers: string;
  ts: number;
}
export interface BackupDeps {
  store: Pick<Db, 'getKv' | 'setKv' | 'copyTo'>;
  /** null turns copies off. */
  dir: string | null;
  say: (text: string) => void;
}

export class Backup {
  private readonly d: BackupDeps;
  private retryAt = 0;
  private problem: string | null = null;

  constructor(d: BackupDeps) {
    this.d = d;
  }

  /** Once a second. Makes one copy after each day's close, or later when the app was off then. */
  second(now: number): void {
    if (!this.d.dir || now < this.retryAt) return;
    const covers = istDate(istMsOfDay(now) >= FROM ? now : now - DAY);
    try {
      if ((this.last()?.covers ?? '') >= covers) return;
      this.copy(this.d.dir, now);
      this.d.store.setKv(KEY, { covers, ts: now } satisfies Last);
      this.problem = null;
    } catch (err) {
      this.retryAt = now + RETRY_MS;
      const said = this.problem !== null;
      this.problem = `The last try failed at ${shortTime(now)} IST. The app tries again every 10 minutes. Check that the folder exists and the disk is not full.`;
      if (said) return;
      log('backup', 'The daily copy could not be made', err);
      this.d.say('The daily backup copy could not be made. Trading goes on. See Connect.');
    }
  }

  status(): FileStatus {
    const { dir } = this.d;
    if (!dir) return { ok: false, text: 'Copies are off.', missing: [] };
    const last = this.last();
    const made = last ? `Last copy on ${shortTime(last.ts)} IST` : 'No copy yet';
    if (this.problem) return { ok: false, text: `${made}. ${this.problem}`, missing: [] };
    return { ok: last !== null, text: `${made}. One copy a day after 15:35, in the folder ${dir}. The newest ${KEEP_COPIES} are kept.`, missing: [] };
  }

  private last(): Last | null {
    return this.d.store.getKv<Last>(KEY);
  }

  private copy(dir: string, now: number): void {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    // Written under another name first, so a half-made copy never replaces a good one.
    const part = join(dir, 'tradepilot-unfinished.db');
    rmSync(part, { force: true });
    this.d.store.copyTo(part);
    chmodSync(part, 0o600);
    renameSync(part, join(dir, `tradepilot-${istDate(now)}.db`));
    for (const old of readdirSync(dir).filter((f) => NAME.test(f)).sort().slice(0, -KEEP_COPIES)) rmSync(join(dir, old));
  }
}
