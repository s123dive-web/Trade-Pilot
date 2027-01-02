// O19: alerts to the owner's own Telegram bot. It only sends (S12), and nothing in engine/ or brokers/ knows it exists.
import { randomUUID } from 'node:crypto';
import { alertText, closedText, morningText, NEW_RULE, openedText, rangText, ruleHolds, stepRule, summaryText, type AlertRule, type AlertTag, type RuleSight, type RuleState } from '../core/alerts.ts';
import { DAY, isSessionOpen, istDate, istMsOfDay, istTime, MINUTE, parseHhmm } from '../core/time.ts';
import type { Mode } from '../core/types.ts';
import type { Position } from '../engine/types.ts';
import type { AlertsPage, Condition, ModeAnswer, Settings } from './api-types.ts';
import type { AlertRow, Db } from './db.ts';
import { log, scrub } from './log.ts';

/** O19 item 6. Typed by ID, so a new condition does not compile until it has its place here. */
export const CONDITION_ALERTS: Record<Condition['id'], 'ALWAYS' | 'MARKET_HOURS' | 'NEVER'> = {
  KILL_ON: 'ALWAYS', STEP_FAILED: 'ALWAYS', DAY_LOSS: 'ALWAYS', WEEK_LOSS: 'ALWAYS', TOTAL_LOSS: 'ALWAYS', MISMATCH: 'ALWAYS', ACCOUNT_REFUSED: 'ALWAYS', ADDRESS_WRONG: 'ALWAYS', CLOCK_WRONG: 'ALWAYS', NOT_COMPARED: 'ALWAYS',
  DATA_STALE: 'MARKET_HOURS', FEED_PROBLEM: 'MARKET_HOURS', INSTRUMENT_STOPPED: 'MARKET_HOURS', NEEDS_LOGIN: 'MARKET_HOURS',
  DAY_UNKNOWN: 'NEVER', MARKET_CLOSED: 'NEVER', CHARGES_MISSING: 'NEVER', LIVE_BLOCKED: 'NEVER', LIVE_OPEN: 'NEVER',
};
const LASTED_MS = 2 * MINUTE;
const GONE_MS = 30 * MINUTE;
const MOST_A_DAY_EACH = 3;
const LOOK_MS = 30_000;

const SEND_TIMEOUT_MS = 10_000;
const GAP_MS = 1000;
const RETRY_MS = [5_000, 30_000, 120_000];
export const MOST_A_DAY = 100;
const LIMIT_TEXT = 'Alert limit reached. No more alerts today.';
const TEST_WAIT_MS = 12_000;

const MORNING = { from: parseHhmm('09:00') * MINUTE, to: parseHhmm('09:15') * MINUTE };
const SUMMARY_FROM = parseHhmm('15:40') * MINUTE;
/** A trade is closed the same day, or the next market day when something went wrong. */
const TRADES_BACK_MS = 7 * DAY;

const CONDITIONS_KEY = 'alert-conditions';
const SINCE_KEY = 'alert-since';
const ruleKey = (id: string): string => `alert-rule:${id}`;

/** What is known about one condition. since: null while it is gone. */
interface Seen {
  since: number | null;
  last: number;
  rang: boolean;
  day: string;
  n: number;
}

export interface AlertDeps {
  db: Db;
  now: () => number;
  steady: () => number;
  root: string;
  token: string | null;
  chatId: string | null;
  settings: () => Settings;
  mode: () => Mode;
  conditions: () => Condition[];
  tradingDay: () => boolean;
  loggedIn: () => boolean;
  killed: () => boolean;
  /** The strategies that are ticked, in words. */
  strategies: () => string[];
  /** The last price of a watched name when it is as fresh as G9 asks, in paise. */
  price: (name: string) => number | null;
  /** Yesterday's last price in paise, or null when it is not known. */
  ref: (name: string) => number | null;
  say: (text: string) => void;
  onChange: () => void;
}

export class Alerts {
  private readonly d: AlertDeps;
  private nextLook = -Infinity;
  private lastSend = -Infinity;
  private busy: Promise<void> | null = null;
  private readonly done = new Map<string, () => void>();

  constructor(d: AlertDeps) {
    this.d = d;
    // It was on its way when the app stopped. Whether it arrived is not known, and twice is worse than never.
    for (const a of d.db.alertsIn('SENDING')) d.db.saveAlert({ ...a, state: 'DROPPED', doneAt: d.now(), why: 'the app stopped while it was being sent' });
  }

  private get set(): boolean {
    return this.d.token !== null && this.d.chatId !== null;
  }

  /** Once a second. Never waits for Telegram. */
  second(): void {
    if (!this.set) return;
    if (this.d.mode() !== 'REPLAY') {
      this.since('filings');
      this.trades();
      this.clock();
      this.ownRules();
      if (this.d.steady() >= this.nextLook) {
        this.nextLook = this.d.steady() + LOOK_MS;
        this.conditions();
      }
    }
    this.pump();
  }
  /** Puts one alert in the queue. The same key never goes out twice, also after a restart. */
  raise(key: string, tag: AlertTag, body: string): void {
    if (this.set) this.d.db.addAlert(key, this.d.now(), alertText(tag, this.d.now(), scrub(body)));
  }

  // ---- what rings ----

  /** Only what happened after the switch went on, so turning it on never sends the whole morning. */
  private since(what: 'live_trades' | 'paper_trades' | 'filings'): number | null {
    const all = this.d.db.getKv<Record<string, number>>(SINCE_KEY) ?? {};
    const on = this.d.settings().alerts[what];
    if (!on && all[what] === undefined) return null;
    if (on && all[what] !== undefined) return all[what];
    const { [what]: _was, ...rest } = all;
    this.d.db.setKv(SINCE_KEY, on ? { ...rest, [what]: this.d.now() } : rest);
    return on ? this.d.now() : null;
  }
  /** Filings use the same start. */
  filingsSince(): number | null {
    return this.set ? this.since('filings') : null;
  }
  private trades(): void {
    for (const [mode, what] of [['LIVE', 'live_trades'], ['PAPER', 'paper_trades']] as const) {
      const since = this.since(what);
      if (since === null) continue;
      for (const p of this.d.db.positionsSince(mode, this.d.now() - TRADES_BACK_MS)) {
        if (p.openedAt !== null && p.openedAt >= since && p.state !== 'ENTRY_PENDING') this.once(`${p.id}:OPEN`, () => this.raise(`${p.id}:OPEN`, mode, openedText(tradeOf(p))));
        if (p.state === 'CLOSED' && p.closedAt !== null && p.closedAt >= since) {
          const net = this.d.settings().alerts.amounts ? p.net : null;
          this.once(`${p.id}:CLOSE`, () => this.raise(`${p.id}:CLOSE`, mode, closedText({ symbol: p.instrument.symbol, direction: p.direction, qty: p.filledQty, exit: p.exitPaise!, reason: p.exitReason!, net })));
        }
      }
    }
  }
  /** Keys already raised by this run, so the database is not asked every second. */
  private readonly raised = new Set<string>();
  private once(key: string, raise: () => void): void {
    if (this.raised.has(key)) return;
    raise();
    this.raised.add(key);
  }
  private clock(): void {
    const { db } = this.d;
    const now = this.d.now();
    if (!this.d.tradingDay()) return;
    const [at, day, { morning, summary, amounts }] = [istMsOfDay(now), istDate(now), this.d.settings().alerts];
    if (morning && at >= MORNING.from && at < MORNING.to) {
      this.once(`MORNING:${day}`, () => this.raise(`MORNING:${day}`, 'APP', morningText({ loggedIn: this.d.loggedIn(), mode: this.d.mode(), strategies: this.d.strategies(), kill: this.d.killed() })));
    }
    if (summary && at >= SUMMARY_FROM) {
      const mode = this.d.mode() as 'PAPER' | 'LIVE';
      this.once(`SUMMARY:${day}`, () => this.raise(`SUMMARY:${day}`, mode, summaryText({ nets: db.positions(mode, day).filter((p) => p.state === 'CLOSED').map((p) => p.net ?? 0), amounts })));
    }
  }
  private conditions(): void {
    const { db } = this.d;
    const now = this.d.now();
    const day = istDate(now);
    const seen = db.getKv<Partial<Record<Condition['id'], Seen>>>(CONDITIONS_KEY) ?? {};
    const before = JSON.stringify(seen);
    const here = this.d.conditions();
    for (const [id, s] of Object.entries(seen) as [Condition['id'], Seen][]) if (!here.some((c) => c.id === id)) seen[id] = { ...s, since: null };
    for (const c of here) {
      const list = CONDITION_ALERTS[c.id];
      if (list === 'NEVER') continue;
      const was = seen[c.id];
      const s: Seen = { since: was?.since ?? now, last: now, rang: was !== undefined && now - was.last < GONE_MS && was.rang, day, n: was?.day === day ? was.n : 0 };
      seen[c.id] = s;
      const due = list === 'ALWAYS' || (this.d.tradingDay() && isSessionOpen(now) && now - s.since! >= LASTED_MS);
      if (s.rang || !due) continue;
      s.rang = true;
      if (s.n >= MOST_A_DAY_EACH) continue;
      s.n++;
      const mode = this.d.mode();
      this.raise(`COND:${c.id}:${day}:${s.n}`, c.id.endsWith('_LOSS') && mode !== 'REPLAY' ? mode : 'APP', `${c.title}. ${c.next}`);
    }
    if (JSON.stringify(seen) !== before) db.setKv(CONDITIONS_KEY, seen);
  }

  // ---- the owner's own alerts ----

  /** What a rule can see now, or why it cannot be checked. */
  private sight(r: AlertRule): RuleSight | string {
    const now = this.d.now();
    const base: RuleSight = { minute: Math.floor(istMsOfDay(now) / MINUTE), price: null, ref: null };
    const { watchlist } = this.d.settings();
    if (r.type !== 'time' && ![...watchlist.indices, ...watchlist.stocks].some((n) => n === r.name)) return `Not checked: ${r.name} is not on your watchlist any more`;
    if (this.d.mode() === 'REPLAY') return 'Not checked in REPLAY';
    if (!this.d.tradingDay()) return 'Not checked today: no market day';
    if (!this.d.loggedIn()) return 'Not checked: log in to Zerodha first';
    if (r.type === 'time') return base;
    if (!isSessionOpen(now)) return 'Checked from 09:15 to 15:30';
    const price = this.d.price(r.name);
    if (price === null) return `Not checked now: no fresh price of ${r.name}`;
    const ref = r.type === 'pct_move' ? this.d.ref(r.name) : null;
    if (r.type === 'pct_move' && ref === null) return `Not checked: yesterday's last price of ${r.name} is not known`;
    return { ...base, price, ref };
  }
  private ruleState(id: string): RuleState {
    return this.d.db.getKv<RuleState>(ruleKey(id)) ?? NEW_RULE;
  }
  private ownRules(): void {
    for (const r of this.d.settings().alerts.rules) {
      const s = this.sight(r);
      if (typeof s === 'string') continue;
      const holds = ruleHolds(r, s);
      if (holds === null) continue;
      const was = this.ruleState(r.id);
      const { state, ring } = stepRule(r, was, holds, this.d.now());
      if (ring !== null) this.raise(`RULE:${r.id}:${state.day}:${ring}`, 'APP', rangText(r, s));
      if (state !== was) this.d.db.setKv(ruleKey(r.id), state);
    }
  }
  /** After the owner saved. A time that has passed today starts tomorrow, and a rule that is gone leaves nothing behind. */
  rulesSaved(before: AlertRule[], after: AlertRule[]): void {
    const now = this.d.now();
    for (const r of before) if (!after.some((x) => x.id === r.id)) this.d.db.delKv(ruleKey(r.id));
    for (const r of after) {
      if (r.type === 'time' && !before.some((x) => x.id === r.id) && istMsOfDay(now) >= parseHhmm(r.at) * MINUTE) this.d.db.setKv(ruleKey(r.id), { ...NEW_RULE, day: istDate(now) });
    }
  }

  // ---- sending ----

  /** One message at a time, and never more than one a second. */
  private pump(): void {
    const { db } = this.d;
    const now = this.d.now();
    if (this.busy || this.d.steady() - this.lastSend < GAP_MS) return;
    const a = db.nextAlert(now);
    if (!a) return;
    const day = istDate(now);
    const first = a.day === null;
    const sent = first ? db.alertsOn(day) : 0;
    if (sent >= MOST_A_DAY) {
      db.saveAlert({ ...a, state: 'LIMIT', doneAt: now, why: 'the limit of this day was reached' });
      return this.finish(a.key);
    }
    const row: AlertRow = { ...a, state: 'SENDING', tries: a.tries + 1, day: a.day ?? day, text: sent === MOST_A_DAY - 1 ? alertText('APP', now, LIMIT_TEXT) : a.text };
    db.saveAlert(row);
    this.lastSend = this.d.steady();
    this.busy = this.send(row.text).then((why) => this.answered(row, why)).catch((err: unknown) => log('alerts', 'the answer could not be stored', err)).finally(() => {
      this.busy = null;
    });
  }
  private answered(row: AlertRow, why: string | null): void {
    const { db } = this.d;
    const now = this.d.now();
    const wait = RETRY_MS[row.tries - 1];
    if (why === null) db.saveAlert({ ...row, state: 'SENT', doneAt: now, why: null });
    else if (wait !== undefined && !row.key.startsWith('TEST:')) db.saveAlert({ ...row, state: 'WAITING', nextAt: now + wait, why });
    else {
      db.saveAlert({ ...row, state: 'DROPPED', doneAt: now, why });
      this.d.say(`An alert could not be sent and was dropped: ${why}. Trading is not affected.`);
    }
    this.finish(row.key);
    this.d.onChange();
  }
  /** null when Telegram took it, else why not. Its answer is data: only `ok: true` counts. */
  private async send(text: string): Promise<string | null> {
    const { root, token, chatId } = this.d;
    try {
      const res = await fetch(`${root}/bot${token}/sendMessage`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ chat_id: chatId, text }), signal: AbortSignal.timeout(SEND_TIMEOUT_MS), redirect: 'error',
      });
      const body = (await res.json().catch(() => null)) as { ok?: unknown; description?: unknown } | null;
      if (body?.ok === true) return null;
      return typeof body?.description === 'string' ? `Telegram said "${scrub(body.description.replace(/[^\x20-\x7e]/g, '')).slice(0, 100)}"` : 'Telegram gave an answer that is not understood';
    } catch {
      // The fault can name the address, and that holds the token (S7).
      return 'Telegram did not answer';
    }
  }
  private finish(key: string): void {
    this.done.get(key)?.();
    this.done.delete(key);
  }
  /** Goes through the same queue as every other alert, with one try. */
  async test(): Promise<ModeAnswer> {
    if (!this.set) return { ok: false, why: 'The bot is not set up yet.' };
    if (this.done.size > 0) return { ok: false, why: 'A test alert is already on its way.' };
    const key = `TEST:${randomUUID()}`;
    const over = new Promise<void>((r) => this.done.set(key, r));
    this.raise(key, 'APP', 'Test alert from TradePilot. Alerts work.');
    const timer = setTimeout(() => this.finish(key), TEST_WAIT_MS);
    this.pump();
    await over;
    clearTimeout(timer);
    const a = this.d.db.alertByKey(key);
    if (a?.state === 'SENT') return { ok: true };
    return { ok: false, why: a?.state === 'LIMIT' ? `The limit of ${MOST_A_DAY} alerts for today is reached.` : a?.state === 'DROPPED' ? `The test alert did not arrive: ${a.why}.` : 'The test alert waits behind other alerts.' };
  }
  /** For tests and for a clean stop. */
  async idle(): Promise<void> {
    await this.busy;
  }

  page(): AlertsPage {
    const { db } = this.d;
    const last = db.lastAlert();
    return {
      set: this.set,
      missing: [this.d.token === null && 'TELEGRAM_BOT_TOKEN', this.d.chatId === null && 'TELEGRAM_CHAT_ID'].filter((x) => x !== false),
      last: last ? { ts: last.doneAt!, ok: last.state === 'SENT', text: last.state === 'SENT' ? `Sent at ${istTime(last.doneAt!)} IST` : `Not sent: ${last.why}` } : null,
      today: db.alertsOn(istDate(this.d.now())), mostADay: MOST_A_DAY, waiting: db.alertsIn('WAITING').length,
      rules: Object.fromEntries(this.d.settings().alerts.rules.map((r) => {
        const [s, { rangAt, armed }] = [this.sight(r), this.ruleState(r.id)];
        return [r.id, { rangAt, armed, notChecked: typeof s === 'string' ? s : null }];
      })),
    };
  }
}

const tradeOf = (p: Position) => ({
  symbol: p.instrument.symbol, direction: p.direction, qty: p.filledQty, entry: p.entryPaise, stop: p.stopPaise, target: p.targetPaise,
  byIndex: p.byIndex ? { name: p.underlying, stop: p.byIndex.stop, target: p.byIndex.target } : undefined,
});
