// Past prices for "Paper on historical data" (O16). They live in their own file, history.db, never in the app's database (S11).
import { gunzipSync, gzipSync } from 'node:zlib';
import { DatabaseSync } from 'node:sqlite';
import type { Candle, Instrument } from '../core/types.ts';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
CREATE TABLE IF NOT EXISTS contracts (id TEXT NOT NULL, underlying TEXT NOT NULL, kind TEXT NOT NULL, expiry TEXT NOT NULL, doc TEXT NOT NULL, PRIMARY KEY (id, expiry)) STRICT;
CREATE TABLE IF NOT EXISTS nearest (underlying TEXT NOT NULL, day TEXT NOT NULL, expiry TEXT NOT NULL, PRIMARY KEY (underlying, day)) STRICT;
CREATE TABLE IF NOT EXISTS bars (id TEXT NOT NULL, step TEXT NOT NULL, day TEXT NOT NULL, count INTEGER NOT NULL, doc BLOB NOT NULL, PRIMARY KEY (id, step, day)) STRICT;
`;
/** One-minute prices, or the 15-minute candles the checks read. */
export type Step = 'minute' | '15minute';
type Packed = [number, number, number, number, number, number];

export class HistoryStore {
  private readonly db: DatabaseSync;

  constructor(path: string) {
    this.db = new DatabaseSync(path);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
    this.db.exec(SCHEMA);
  }
  close(): void {
    this.db.close();
  }
  getKv<T>(key: string): T | null {
    const row = this.db.prepare('SELECT value FROM kv WHERE key = ?').get(key) as { value: string } | undefined;
    return row ? (JSON.parse(row.value) as T) : null;
  }
  setKv(key: string, value: unknown): void {
    this.db.prepare('INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(key, JSON.stringify(value));
  }

  saveContracts(list: Instrument[]): void {
    const put = this.db.prepare('INSERT INTO contracts (id, underlying, kind, expiry, doc) VALUES (?, ?, ?, ?, ?) ON CONFLICT (id, expiry) DO UPDATE SET doc = excluded.doc');
    this.db.exec('BEGIN');
    try {
      for (const i of list) put.run(i.id, i.underlying, i.kind, i.expiry ?? '', JSON.stringify(i));
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }
  /** The stock or index of this name, as Zerodha listed it. */
  named(underlying: string): Instrument | null {
    const row = this.db.prepare("SELECT doc FROM contracts WHERE underlying = ? AND kind <> 'OPTION'").get(underlying) as { doc: string } | undefined;
    return row ? (JSON.parse(row.doc) as Instrument) : null;
  }
  options(underlying: string, expiry: string): Instrument[] {
    const rows = this.db.prepare("SELECT doc FROM contracts WHERE underlying = ? AND kind = 'OPTION' AND expiry = ?").all(underlying, expiry) as { doc: string }[];
    return rows.map((r) => JSON.parse(r.doc) as Instrument);
  }

  /** What was known first stays: a later list may have lost the true nearest expiry. */
  saveNearest(underlying: string, day: string, expiry: string): void {
    this.db.prepare('INSERT INTO nearest (underlying, day, expiry) VALUES (?, ?, ?) ON CONFLICT DO NOTHING').run(underlying, day, expiry);
  }
  /** The nearest expiry after this day, or null when it is not known. It is never guessed. */
  nearest(underlying: string, day: string): string | null {
    // The nearest expiry of an earlier day is still the nearest one until that expiry comes.
    const row = this.db.prepare('SELECT expiry FROM nearest WHERE underlying = ? AND day <= ? AND expiry > ? ORDER BY day DESC LIMIT 1').get(underlying, day, day) as { expiry: string } | undefined;
    return row?.expiry ?? null;
  }

  saveBars(id: string, step: Step, day: string, bars: Candle[]): void {
    const packed: Packed[] = bars.map((c) => [c.ts, c.open, c.high, c.low, c.close, c.volume]);
    this.db.prepare('INSERT INTO bars (id, step, day, count, doc) VALUES (?, ?, ?, ?, ?) ON CONFLICT (id, step, day) DO UPDATE SET count = excluded.count, doc = excluded.doc')
      .run(id, step, day, BigInt(bars.length), gzipSync(JSON.stringify(packed)));
  }
  /** null: never saved. An empty list: saved, and there was no trade in it that day. */
  bars(id: string, step: Step, day: string): Candle[] | null {
    const row = this.db.prepare('SELECT doc FROM bars WHERE id = ? AND step = ? AND day = ?').get(id, step, day) as { doc: Uint8Array } | undefined;
    if (!row) return null;
    return (JSON.parse(gunzipSync(row.doc).toString()) as Packed[]).map(([ts, open, high, low, close, volume]) => ({ ts, open, high, low, close, volume }));
  }
  /** Removes what is older than this day. */
  dropBars(before: string): void {
    this.db.prepare('DELETE FROM bars WHERE day < ?').run(before);
  }
  /** Days saved for this instrument, oldest first, with how many prices each has. */
  days(id: string, step: Step): { day: string; count: number }[] {
    return (this.db.prepare('SELECT day, count FROM bars WHERE id = ? AND step = ? ORDER BY day').all(id, step) as { day: string; count: number }[]).map((r) => ({ ...r }));
  }
}
