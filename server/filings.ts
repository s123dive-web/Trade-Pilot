// O21: reads three public feeds of the NSE for the watched stocks. Nothing else in the app waits for it.
import { createHash } from 'node:crypto';
import { companyKey, FEEDS, readCompanies, readFeed, symbolInLink, symbolInText, type FeedName } from '../core/filings.ts';
import type { ResultsToday } from '../core/types.ts';
import { DAY, fromIst, istDate, istMsOfDay, istTime, MINUTE } from '../core/time.ts';
import type { FilingsPage } from './api-types.ts';
import type { Db, Filing } from './db.ts';

const PATHS: Record<FeedName, string> = { announcements: 'Online_announcements.xml', board: 'Board_Meetings.xml', results: 'Financial_Results.xml' };
const NAMES: Record<FeedName, string> = { announcements: 'Announcements', board: 'Board meetings', results: 'Financial results' };
const COMPANIES = '/content/equities/EQUITY_L.csv';
const FROM = 8 * 60 * MINUTE;
const TO = 18 * 60 * MINUTE;
const EVERY_MS = 15 * MINUTE;
const TIMEOUT_MS = 10_000;
const KEEP_MS = 30 * DAY;
const SHOWN = 10;
const MAX_BYTES = 10_000_000;
const KEY = 'filing-feeds';

interface Seen {
  /** When the last round began. */
  tried: number;
  feeds: Partial<Record<FeedName, { okAt: number | null; badSince: number | null; why: string | null }>>;
  /** The stocks the board meetings were last read for. */
  board: string[];
}

export interface FilingsDeps {
  db: Db;
  now: () => number;
  root: string;
  stocks: () => string[];
  tradingDay: () => boolean;
  /** A new filing: the alert is not this file's concern. */
  onNew: (f: Filing) => void;
  onChange: () => void;
  onError: (what: string, err: unknown) => void;
}

export class Filings {
  private readonly d: FilingsDeps;
  private companies: { day: string; list: Map<string, string> } | null = null;
  private companiesTried = -Infinity;
  private busy: Promise<void> | null = null;
  private stopping = new AbortController();
  private today: { key: string; symbols: Set<string> } | null = null;
  private changes = 0;

  constructor(d: FilingsDeps) {
    this.d = d;
  }

  /** Once a second. A round every 15 minutes, also across a restart. */
  second(): void {
    const now = this.d.now();
    const at = istMsOfDay(now);
    if (this.busy || this.stopping.signal.aborted || at < FROM || at > TO || !this.d.tradingDay() || this.d.stocks().length === 0) return;
    const names = this.companies?.day !== istDate(now) && now - this.companiesTried >= EVERY_MS;
    const feeds = now - this.seen().tried >= EVERY_MS;
    if (!names && !feeds) return;
    this.busy = this.round(names, feeds).catch((err: unknown) => this.d.onError('filings', err)).finally(() => {
      this.busy = null;
    });
  }
  async idle(): Promise<void> {
    await this.busy;
  }
  async stop(): Promise<void> {
    this.stopping.abort();
    await this.busy;
  }

  /** O21 item 5. NO means that no such filing was seen. */
  resultsToday(symbol: string): ResultsToday {
    const now = this.d.now();
    const day = istDate(now);
    const start = fromIst(day, '00:00');
    const key = `${day} ${this.changes}`;
    if (this.today?.key !== key) this.today = { key, symbols: new Set(this.d.db.resultsOn(day, start, start + DAY)) };
    if (this.today.symbols.has(symbol)) return 'YES';
    const { feeds, board } = this.seen();
    return (feeds.board?.okAt ?? 0) >= start + FROM && board.includes(symbol) ? 'NO' : 'UNKNOWN';
  }
  page(): FilingsPage {
    const { feeds } = this.seen();
    const stocks = this.d.stocks();
    const now = this.d.now();
    return {
      items: this.d.db.filings(stocks, SHOWN).map(({ id, ts, symbol, tag, title, text, link }) => ({ id, ts, symbol, tag, title, text, link })),
      broken: FEEDS.flatMap((f) => (feeds[f]?.badSince ? [{ name: NAMES[f], since: feeds[f].badSince, why: feeds[f].why ?? '' }] : [])),
      readAt: FEEDS.reduce<number | null>((a, f) => (feeds[f]?.okAt && (a === null || feeds[f].okAt > a) ? feeds[f].okAt : a), null),
      today: stocks.filter((s) => this.resultsToday(s) === 'YES'),
      known: stocks.every((s) => this.resultsToday(s) !== 'UNKNOWN'),
      unmatched: this.companies && istDate(now) === this.companies.day ? stocks.filter((s) => ![...this.companies!.list.values()].includes(s)) : [],
      watched: stocks.length,
    };
  }

  private seen(): Seen {
    return this.d.db.getKv<Seen>(KEY) ?? { tried: 0, feeds: {}, board: [] };
  }
  private async get(path: string): Promise<string> {
    const res = await fetch(`${this.d.root}${path}`, { headers: { 'User-Agent': 'TradePilot' }, redirect: 'error', signal: AbortSignal.any([AbortSignal.timeout(TIMEOUT_MS), this.stopping.signal]) });
    if (!res.ok) throw new Error(`the NSE answered ${res.status}`);
    const text = await res.text();
    if (text.length > MAX_BYTES) throw new Error('the answer is too long');
    return text;
  }
  private async round(names: boolean, feeds: boolean): Promise<void> {
    const { db, now } = this.d;
    if (feeds) db.setKv(KEY, { ...this.seen(), tried: now() });
    if (names) {
      this.companiesTried = now();
      const list = await this.get(COMPANIES).then(readCompanies).catch(() => null);
      if (list) this.companies = { day: istDate(now()), list };
      // The feeds came first and could not be matched by name, so they are read with the names now.
      else if (!feeds) return;
    }
    if (!feeds && !names) return;
    const stocks = this.d.stocks();
    const byName = this.companies?.list ?? new Map<string, string>();
    const named = new Set(byName.values());
    for (const feed of FEEDS) {
      if (!feeds && !(feed === 'board' && stocks.some((s) => !this.seen().board.includes(s)))) continue;
      const r = await this.get(`/content/RSS/${PATHS[feed]}`).then((xml) => readFeed(feed, xml), (err: Error) => ({ ok: false as const, why: /^the (NSE|answer)/.test(err.message) ? err.message : 'the NSE did not answer' }));
      if (this.stopping.signal.aborted) return;
      const was = this.seen();
      if (r.ok) {
        const today = istDate(now());
        for (const x of r.items) {
          const symbol = [symbolInLink(x.link), symbolInText(x.text)].find((s) => s !== null && stocks.includes(s)) ?? byName.get(companyKey(x.title));
          if (!symbol || !stocks.includes(symbol) || (x.ts < now() - KEEP_MS && (x.meeting ?? '') < today)) continue;
          const f: Filing = { id: createHash('sha256').update(`${feed}\n${x.raw}`).digest('hex').slice(0, 16), symbol, feed, ts: x.ts, meeting: x.meeting, tag: x.tag, title: x.title, text: x.text, link: x.link };
          if (db.addFiling(f)) this.d.onNew(f);
        }
      }
      db.setKv(KEY, {
        ...was, board: feed === 'board' && r.ok ? stocks.filter((s) => named.has(s)) : was.board,
        feeds: { ...was.feeds, [feed]: r.ok ? { okAt: now(), badSince: null, why: null } : { okAt: was.feeds[feed]?.okAt ?? null, badSince: was.feeds[feed]?.badSince ?? now(), why: r.why } },
      } satisfies Seen);
    }
    db.dropFilings(now() - KEEP_MS, istDate(now()));
    this.changes++;
    this.d.onChange();
  }
}
export const filingAlert = (f: Filing): string => `${f.symbol}, new filing at ${istTime(f.ts)}: ${f.tag}. ${f.text || f.title}`;
