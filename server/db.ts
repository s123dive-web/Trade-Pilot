// SQLite storage. The only file that uses node:sqlite.
// DatabaseSync is the older name of Database. It exists on both Node 24 and 26.
import { DatabaseSync } from 'node:sqlite';
import type { FeedName, FilingTag } from '../core/filings.ts';
import type { Candle, Mode } from '../core/types.ts';
import type { BrokerOrder } from '../brokers/types.ts';
import type { SimBookStore } from '../brokers/sim.ts';
import { isLive } from '../engine/position.ts';
import type { FeedEvent, JournalKind, JournalRow, NewJournalRow, OrderRecord, Position, Store } from '../engine/types.ts';
import type { StoredReplay } from './time-machine.ts';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
CREATE TABLE IF NOT EXISTS journal (id INTEGER PRIMARY KEY, mode TEXT NOT NULL, day TEXT NOT NULL, underlying TEXT, position_id TEXT, kind TEXT NOT NULL, doc TEXT NOT NULL) STRICT;
CREATE INDEX IF NOT EXISTS journal_day ON journal (mode, day);
CREATE TABLE IF NOT EXISTS events (id INTEGER PRIMARY KEY, mode TEXT NOT NULL, doc TEXT NOT NULL) STRICT;
CREATE TABLE IF NOT EXISTS positions (id TEXT PRIMARY KEY, mode TEXT NOT NULL, day TEXT NOT NULL, live INTEGER NOT NULL, created_at INTEGER NOT NULL, doc TEXT NOT NULL) STRICT;
CREATE INDEX IF NOT EXISTS positions_live ON positions (mode, live);
CREATE TABLE IF NOT EXISTS orders (seq INTEGER PRIMARY KEY, tag TEXT NOT NULL UNIQUE, position_id TEXT NOT NULL, mode TEXT NOT NULL, doc TEXT NOT NULL) STRICT;
CREATE INDEX IF NOT EXISTS orders_position ON orders (position_id);
CREATE TABLE IF NOT EXISTS sim_orders (mode TEXT NOT NULL, id TEXT NOT NULL, doc TEXT NOT NULL, PRIMARY KEY (mode, id)) STRICT;
CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, expires_at INTEGER NOT NULL) STRICT;
CREATE TABLE IF NOT EXISTS candles (name TEXT NOT NULL, ts INTEGER NOT NULL, open INTEGER NOT NULL, high INTEGER NOT NULL, low INTEGER NOT NULL, close INTEGER NOT NULL, volume INTEGER NOT NULL, PRIMARY KEY (name, ts)) STRICT;
CREATE TABLE IF NOT EXISTS marks (position_id TEXT NOT NULL, ts INTEGER NOT NULL, last INTEGER NOT NULL, quote_ts INTEGER NOT NULL, gross INTEGER NOT NULL, net INTEGER NOT NULL, PRIMARY KEY (position_id, ts)) STRICT;
CREATE TABLE IF NOT EXISTS gaps (id INTEGER PRIMARY KEY, mode TEXT NOT NULL, kind TEXT NOT NULL, from_ts INTEGER NOT NULL, to_ts INTEGER NOT NULL) STRICT;
CREATE TABLE IF NOT EXISTS alerts (id INTEGER PRIMARY KEY, key TEXT NOT NULL UNIQUE, ts INTEGER NOT NULL, text TEXT NOT NULL, state TEXT NOT NULL, tries INTEGER NOT NULL, next_at INTEGER NOT NULL, day TEXT, done_at INTEGER, why TEXT) STRICT;
CREATE INDEX IF NOT EXISTS alerts_state ON alerts (state, next_at);
CREATE INDEX IF NOT EXISTS alerts_day ON alerts (day);
CREATE TABLE IF NOT EXISTS filings (id TEXT PRIMARY KEY, symbol TEXT NOT NULL, feed TEXT NOT NULL, ts INTEGER NOT NULL, meeting TEXT, tag TEXT NOT NULL, title TEXT NOT NULL, text TEXT NOT NULL, link TEXT) STRICT;
CREATE INDEX IF NOT EXISTS filings_ts ON filings (ts);
CREATE TABLE IF NOT EXISTS replays (position_id TEXT PRIMARY KEY, doc TEXT NOT NULL) STRICT;
`;

/** The result of an open trade at one moment, as if it were closed at the last price. */
export interface Mark {
  positionId: string;
  ts: number;
  last: number;
  /** When that last price arrived. */
  quoteTs: number;
  gross: number;
  net: number;
}
/** A time when nothing was checked and no open trade was watched (D54). */
export interface Gap {
  mode: Mode;
  kind: 'ASLEEP' | 'STOPPED';
  from: number;
  to: number;
}

/** O19: one alert in the queue. SENDING is stored before the request, so a restart never sends it a second time. */
export interface AlertRow {
  id: number;
  key: string;
  ts: number;
  text: string;
  state: 'WAITING' | 'SENDING' | 'SENT' | 'DROPPED' | 'LIMIT';
  tries: number;
  nextAt: number;
  /** The IST day of the first try. It counts for the limit of that day. */
  day: string | null;
  doneAt: number | null;
  why: string | null;
}
/** O21: one filing of a watched stock. Its words came from outside. */
export interface Filing {
  id: string;
  symbol: string;
  feed: FeedName;
  ts: number;
  meeting: string | null;
  tag: FilingTag;
  title: string;
  text: string;
  link: string | null;
}
const ALERT_COLUMNS = 'id, key, ts, text, state, tries, next_at AS nextAt, day, done_at AS doneAt, why';

/** Where the encrypted Zerodha session is kept. */
export const KITE_SESSION_KEY = 'kite-session';

type Doc = { doc: string };
/** Whole numbers only reach an INTEGER column. */
const int = (n: number): bigint => BigInt(Math.round(n));
const parse = <T>(rows: unknown[]): T[] => (rows as Doc[]).map((r) => JSON.parse(r.doc) as T);

export interface JournalFilter {
  mode: Mode;
  day?: string | undefined;
  underlying?: string | undefined;
}

export class Db implements Store, SimBookStore {
  private readonly db: DatabaseSync;

  constructor(path: string) {
    this.db = new DatabaseSync(path);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;');
    this.db.exec(SCHEMA);
  }
  close(): void {
    this.db.close();
  }

  getKv<T>(key: string): T | null {
    const row = this.db.prepare('SELECT value AS doc FROM kv WHERE key = ?').get(key) as Doc | undefined;
    return row ? (JSON.parse(row.doc) as T) : null;
  }
  setKv(key: string, value: unknown): void {
    this.db.prepare('INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(key, JSON.stringify(value));
  }
  delKv(key: string): void {
    this.db.prepare('DELETE FROM kv WHERE key = ?').run(key);
  }

  addJournal(row: NewJournalRow): JournalRow {
    const full: JournalRow = {
      underlying: null, symbol: null, signal: null, code: null, indicators: null, gates: null, qty: null, entry: null, stop: null, target: null,
      exit: null, gross: null, charges: null, net: null, positionId: null, aiText: null, ...row, id: 0,
    };
    const res = this.db
      .prepare('INSERT INTO journal (mode, day, underlying, position_id, kind, doc) VALUES (?, ?, ?, ?, ?, ?)')
      .run(full.mode, full.day, full.underlying, full.positionId, full.kind, '{}');
    full.id = Number(res.lastInsertRowid);
    this.db.prepare('UPDATE journal SET doc = ? WHERE id = ?').run(JSON.stringify(full), full.id);
    return full;
  }
  updateJournal(id: number, patch: Partial<Pick<JournalRow, 'entry' | 'stop' | 'target' | 'qty' | 'aiText'>>): void {
    const [row] = parse<JournalRow>(this.db.prepare('SELECT doc FROM journal WHERE id = ?').all(id));
    if (row) this.db.prepare('UPDATE journal SET doc = ? WHERE id = ?').run(JSON.stringify({ ...row, ...patch }), id);
  }
  journalForPosition(positionId: string, kind: JournalKind): JournalRow | null {
    return parse<JournalRow>(this.db.prepare('SELECT doc FROM journal WHERE position_id = ? AND kind = ?').all(positionId, kind))[0] ?? null;
  }
  /** Newest first. */
  journal(f: JournalFilter): JournalRow[] {
    return parse<JournalRow>(
      this.db
        .prepare('SELECT doc FROM journal WHERE mode = ? AND (? IS NULL OR day = ?) AND (? IS NULL OR underlying = ?) ORDER BY id DESC')
        .all(f.mode, f.day ?? null, f.day ?? null, f.underlying ?? null, f.underlying ?? null),
    );
  }
  journalFacets(mode: Mode): { days: string[]; underlyings: string[] } {
    const list = (col: string) => (this.db.prepare(`SELECT DISTINCT ${col} AS v FROM journal WHERE mode = ? AND ${col} IS NOT NULL ORDER BY v DESC`).all(mode) as { v: string }[]).map((r) => r.v);
    return { days: list('day'), underlyings: list('underlying') };
  }

  addEvent(e: Omit<FeedEvent, 'id'>): FeedEvent {
    const res = this.db.prepare('INSERT INTO events (mode, doc) VALUES (?, ?)').run(e.mode, JSON.stringify(e));
    return { ...e, id: Number(res.lastInsertRowid) };
  }
  /** Newest first. */
  events(mode: Mode, limit: number): FeedEvent[] {
    const rows = this.db.prepare('SELECT id, doc FROM events WHERE mode = ? ORDER BY id DESC LIMIT ?').all(mode, BigInt(limit)) as (Doc & { id: number })[];
    return rows.map((r) => ({ ...(JSON.parse(r.doc) as Omit<FeedEvent, 'id'>), id: r.id }));
  }

  savePosition(p: Position): void {
    this.db
      .prepare('INSERT INTO positions (id, mode, day, live, created_at, doc) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (id) DO UPDATE SET live = excluded.live, doc = excluded.doc')
      .run(p.id, p.mode, p.day, isLive(p) ? 1n : 0n, BigInt(p.createdAt), JSON.stringify(p));
  }
  /** Oldest first. */
  positions(mode: Mode, day?: string): Position[] {
    return parse<Position>(this.db.prepare('SELECT doc FROM positions WHERE mode = ? AND (? IS NULL OR day = ?) ORDER BY created_at, rowid').all(mode, day ?? null, day ?? null));
  }
  livePositions(mode: Mode): Position[] {
    return parse<Position>(this.db.prepare('SELECT doc FROM positions WHERE mode = ? AND live = 1 ORDER BY created_at, rowid').all(mode));
  }
  realised(mode: Mode, from: { day?: string; closedAt?: number } = {}): number {
    const row = this.db
      .prepare("SELECT coalesce(sum(json_extract(doc, '$.net')), 0) AS net FROM positions WHERE mode = ? AND live = 0 AND day >= ? AND coalesce(json_extract(doc, '$.closedAt'), 0) >= ?")
      .get(mode, from.day ?? '', int(from.closedAt ?? 0)) as { net: number };
    return row.net;
  }

  saveOrder(o: OrderRecord): void {
    this.db
      .prepare('INSERT INTO orders (tag, position_id, mode, doc) VALUES (?, ?, ?, ?) ON CONFLICT (tag) DO UPDATE SET doc = excluded.doc')
      .run(o.tag, o.positionId, o.mode, JSON.stringify(o));
  }
  ordersFor(positionId: string): OrderRecord[] {
    return parse<OrderRecord>(this.db.prepare('SELECT doc FROM orders WHERE position_id = ? ORDER BY seq').all(positionId));
  }

  loadSimOrders(mode: Mode): BrokerOrder[] {
    return parse<BrokerOrder>(this.db.prepare('SELECT doc FROM sim_orders WHERE mode = ? ORDER BY rowid').all(mode));
  }
  saveSimOrder(mode: Mode, o: BrokerOrder): void {
    this.db.prepare('INSERT INTO sim_orders (mode, id, doc) VALUES (?, ?, ?) ON CONFLICT (mode, id) DO UPDATE SET doc = excluded.doc').run(mode, o.id, JSON.stringify(o));
  }

  // ---- records for judging afterwards (D54). Trading code never reads them. ----

  /** Keeps the first version of a candle: the one the app used. */
  saveCandles(name: string, list: Candle[]): void {
    const add = this.db.prepare('INSERT OR IGNORE INTO candles (name, ts, open, high, low, close, volume) VALUES (?, ?, ?, ?, ?, ?, ?)');
    this.db.exec('BEGIN');
    try {
      for (const c of list) add.run(name, int(c.ts), int(c.open), int(c.high), int(c.low), int(c.close), int(c.volume));
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }
  lastCandle(name: string): number | null {
    return (this.db.prepare('SELECT max(ts) AS ts FROM candles WHERE name = ?').get(name) as { ts: number | null }).ts;
  }
  /** Oldest first. */
  candles(name: string): Candle[] {
    return this.db.prepare('SELECT ts, open, high, low, close, volume FROM candles WHERE name = ? ORDER BY ts').all(name) as unknown as Candle[];
  }
  addMark(m: Mark): void {
    this.db
      .prepare('INSERT OR REPLACE INTO marks (position_id, ts, last, quote_ts, gross, net) VALUES (?, ?, ?, ?, ?, ?)')
      .run(m.positionId, int(m.ts), int(m.last), int(m.quoteTs), int(m.gross), int(m.net));
  }
  /** Oldest first. */
  marks(positionId: string): Mark[] {
    return this.db.prepare('SELECT position_id AS positionId, ts, last, quote_ts AS quoteTs, gross, net FROM marks WHERE position_id = ? ORDER BY ts').all(positionId) as unknown as Mark[];
  }
  addGap(g: Gap): void {
    this.db.prepare('INSERT INTO gaps (mode, kind, from_ts, to_ts) VALUES (?, ?, ?, ?)').run(g.mode, g.kind, int(g.from), int(g.to));
  }
  /** Oldest first. */
  gaps(): Gap[] {
    return this.db.prepare('SELECT mode, kind, from_ts AS "from", to_ts AS "to" FROM gaps ORDER BY id').all() as unknown as Gap[];
  }

  // ---- alerts (O19). Trading code never reads them. ----

  /** false: this key was there already, so it is not sent again. */
  addAlert(key: string, ts: number, text: string): boolean {
    return this.db.prepare("INSERT OR IGNORE INTO alerts (key, ts, text, state, tries, next_at) VALUES (?, ?, ?, 'WAITING', 0, ?)").run(key, int(ts), text, int(ts)).changes > 0;
  }
  nextAlert(now: number): AlertRow | null {
    return (this.db.prepare(`SELECT ${ALERT_COLUMNS} FROM alerts WHERE state = 'WAITING' AND next_at <= ? ORDER BY next_at, id LIMIT 1`).get(int(now)) as unknown as AlertRow | undefined) ?? null;
  }
  alertByKey(key: string): AlertRow | null {
    return (this.db.prepare(`SELECT ${ALERT_COLUMNS} FROM alerts WHERE key = ?`).get(key) as unknown as AlertRow | undefined) ?? null;
  }
  alertsIn(state: AlertRow['state']): AlertRow[] {
    return this.db.prepare(`SELECT ${ALERT_COLUMNS} FROM alerts WHERE state = ? ORDER BY id`).all(state) as unknown as AlertRow[];
  }
  saveAlert(a: AlertRow): void {
    this.db.prepare('UPDATE alerts SET text = ?, state = ?, tries = ?, next_at = ?, day = ?, done_at = ?, why = ? WHERE id = ?').run(a.text, a.state, int(a.tries), int(a.nextAt), a.day, a.doneAt === null ? null : int(a.doneAt), a.why, int(a.id));
  }
  alertsOn(day: string): number {
    return (this.db.prepare('SELECT count(*) AS n FROM alerts WHERE day = ?').get(day) as { n: number }).n;
  }
  /** The last one that was sent or given up. */
  lastAlert(): AlertRow | null {
    return (this.db.prepare(`SELECT ${ALERT_COLUMNS} FROM alerts WHERE state IN ('SENT', 'DROPPED') ORDER BY done_at DESC, id DESC LIMIT 1`).get() as unknown as AlertRow | undefined) ?? null;
  }
  /** Made from this moment on, oldest first. */
  positionsSince(mode: Mode, ts: number): Position[] {
    return parse<Position>(this.db.prepare('SELECT doc FROM positions WHERE mode = ? AND created_at >= ? ORDER BY created_at, rowid').all(mode, int(ts)));
  }

  /** O21. false when it was here already. */
  addFiling(f: Filing): boolean {
    return this.db.prepare('INSERT OR IGNORE INTO filings (id, symbol, feed, ts, meeting, tag, title, text, link) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(f.id, f.symbol, f.feed, int(f.ts), f.meeting, f.tag, f.title, f.text, f.link).changes > 0;
  }
  /** Newest first. */
  filings(symbols: string[], limit: number): Filing[] {
    return this.db.prepare('SELECT * FROM filings WHERE symbol IN (SELECT value FROM json_each(?)) ORDER BY ts DESC, id LIMIT ?').all(JSON.stringify(symbols), int(limit)) as unknown as Filing[];
  }
  /** Stocks with a results meeting on this day, or results filed on it (from, to: its first and last moment). */
  resultsOn(day: string, from: number, to: number): string[] {
    const rows = this.db.prepare("SELECT DISTINCT symbol FROM filings WHERE (feed = 'board' AND tag = 'results' AND meeting = ?) OR (feed = 'results' AND ts >= ? AND ts < ?) ORDER BY symbol").all(day, int(from), int(to));
    return (rows as { symbol: string }[]).map((r) => r.symbol);
  }
  /** One with a meeting still to come stays. */
  dropFilings(before: number, today: string): void {
    this.db.prepare('DELETE FROM filings WHERE ts < ? AND (meeting IS NULL OR meeting < ?)').run(int(before), today);
  }

  /** O22: by position ID. The trade itself is never changed. */
  saveReplay(positionId: string, r: StoredReplay): void {
    this.db.prepare('INSERT INTO replays (position_id, doc) VALUES (?, ?) ON CONFLICT (position_id) DO UPDATE SET doc = excluded.doc').run(positionId, JSON.stringify(r));
  }
  replayOf(positionId: string): StoredReplay | null {
    const row = this.db.prepare('SELECT doc FROM replays WHERE position_id = ?').get(positionId) as Doc | undefined;
    return row ? (JSON.parse(row.doc) as StoredReplay) : null;
  }

  /** Clears the last REPLAY run. Only made-up sample data is ever deleted. */
  clearReplay(): void {
    for (const table of ['journal', 'events', 'positions', 'orders', 'sim_orders']) this.db.exec(`DELETE FROM ${table} WHERE mode = 'REPLAY'`);
    this.db.exec("DELETE FROM kv WHERE key LIKE '%:REPLAY:%'");
  }

  /** A whole copy in a new file, without logins (S3): the Zerodha session and the owner's sessions stay behind. */
  copyTo(path: string): void {
    this.db.prepare('VACUUM INTO ?').run(path);
    const copy = new DatabaseSync(path);
    try {
      copy.exec('DELETE FROM sessions');
      copy.prepare('DELETE FROM kv WHERE key = ?').run(KITE_SESSION_KEY);
      copy.exec('VACUUM'); // so the deleted rows are gone from the file too
      const { integrity_check: found } = copy.prepare('PRAGMA integrity_check').get() as { integrity_check: string };
      if (found !== 'ok') throw new Error('the copy is damaged');
    } finally {
      copy.close();
    }
  }

  addSession(id: string, expiresAt: number): void {
    this.db.prepare('INSERT INTO sessions (id, expires_at) VALUES (?, ?)').run(id, BigInt(expiresAt));
  }
  hasSession(id: string, now: number): boolean {
    this.db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(BigInt(now));
    return this.db.prepare('SELECT 1 FROM sessions WHERE id = ?').get(id) !== undefined;
  }
  delSession(id: string): void {
    this.db.prepare('DELETE FROM sessions WHERE id = ?').run(id);
  }
}
