// O19: the words of an alert, and when the owner's own alerts ring. Nothing here sends anything.
import { formatRupees, toPaise } from './money.ts';
import { EXIT_WORDS } from './reasons.ts';
import { istDate, istTime, parseHhmm } from './time.ts';
import type { Direction, Mode } from './types.ts';

export const MAX_ALERT = 300;
export type AlertTag = 'LIVE' | 'PAPER' | 'APP';
const NOT_REAL = 'paper, not real';

/** One plain line: who it is about, when, and what. A PAPER text always ends with "paper, not real" (S8), also when it is cut. */
export function alertText(tag: AlertTag, ts: number, body: string): string {
  const end = tag === 'PAPER' ? ` ${NOT_REAL}` : '';
  const start = `[${tag}] ${istTime(ts)} IST `;
  const room = MAX_ALERT - start.length - end.length;
  const line = body.replace(/\s+/g, ' ').trim();
  return `${start}${line.length > room ? `${line.slice(0, room - 1).trimEnd()}…` : line}${end}`;
}

export interface AlertTrade {
  symbol: string;
  direction: Direction;
  qty: number;
  entry: number;
  stop: number;
  target: number | null;
  /** D103: it ends when an index reaches these, not at a price of its own. */
  byIndex?: { name: string; stop: number; target: number | null } | undefined;
}
export function openedText(t: AlertTrade): string {
  const ends = t.byIndex ? `Ends at ${t.byIndex.name} ${level(t.byIndex.stop)} (stop-loss)${t.byIndex.target === null ? ', no target' : ` or ${level(t.byIndex.target)} (target)`}` : `Stop-loss ${formatRupees(t.stop)}${t.target === null ? ', no target' : `, target ${formatRupees(t.target)}`}`;
  return `Trade opened: ${t.symbol} ${t.direction}, ${t.qty} at ${formatRupees(t.entry)}. ${ends}.`;
}
/** An index level is a number, not an amount. */
const level = (paise: number): string => formatRupees(paise).replace('₹', '');
/** net: only when the owner lets amounts leave the computer. */
export function closedText(t: { symbol: string; direction: Direction; qty: number; exit: number; reason: string; net: number | null }): string {
  return `Trade closed: ${t.symbol} ${t.direction}, ${t.qty} at ${formatRupees(t.exit)}, because ${EXIT_WORDS[t.reason] ?? t.reason}.${t.net === null ? '' : ` Net ${formatRupees(t.net)} after charges.`}`;
}
export function morningText(o: { loggedIn: boolean; mode: Mode; strategies: string[]; kill: boolean }): string {
  return `${o.loggedIn ? 'Logged in to Zerodha for today.' : 'Log in to Zerodha before 09:15.'} Mode ${o.mode}, kill switch ${o.kill ? 'ON, so no new trade can start' : 'off'}. Strategies ticked: ${o.strategies.join(', ')}.`;
}
export function summaryText(o: { nets: number[]; amounts: boolean }): string {
  const won = o.nets.filter((n) => n > 0).length;
  const lost = o.nets.filter((n) => n < 0).length;
  if (o.nets.length === 0) return 'Day summary: no trade was closed today.';
  return `Day summary: ${o.nets.length} trade${o.nets.length === 1 ? '' : 's'} closed, ${won} won, ${lost} lost.${o.amounts ? ` Net ${formatRupees(o.nets.reduce((a, b) => a + b, 0))} after charges.` : ''}`;
}

// ---- the owner's own alerts (O19 item 7) ----

export type AlertRule = { id: string; rearm: boolean } & (
  | { type: 'above' | 'below'; name: string; price_rupees: number }
  | { type: 'pct_move'; name: string; pct: number; direction: 'up' | 'down' | 'any' }
  | { type: 'time'; at: string }
);
export type AlertSwitches = Record<'live_trades' | 'paper_trades' | 'morning' | 'summary' | 'filings' | 'amounts', boolean>;
export const MAX_RULES = 20;

/** What a rule looks at now. Prices in paise. */
export interface RuleSight {
  /** Minutes since IST midnight. */
  minute: number;
  price: number | null;
  /** Yesterday's last price. */
  ref: number | null;
}
/** Whether the rule holds, or null when it cannot be known. */
export function ruleHolds(r: AlertRule, s: RuleSight): boolean | null {
  if (r.type === 'time') return s.minute >= parseHhmm(r.at);
  if (s.price === null) return null;
  if (r.type === 'above') return s.price >= toPaise(r.price_rupees);
  if (r.type === 'below') return s.price <= toPaise(r.price_rupees);
  if (r.type !== 'pct_move' || s.ref === null || s.ref <= 0) return null;
  const move = s.price - s.ref;
  if (move === 0 || (r.direction === 'up' && move < 0) || (r.direction === 'down' && move > 0)) return false;
  // Whole numbers on both sides, so exactly 3% counts as 3%.
  return Math.abs(move) * 100 * 1000 >= Math.round(r.pct * 1000) * s.ref;
}

export interface RuleState {
  armed: boolean;
  /** The IST day it last rang, or the day it was made when its time had already passed. */
  day: string | null;
  /** Rings on that day. */
  n: number;
  rangAt: number | null;
}
export const NEW_RULE: RuleState = { armed: true, day: null, n: 0, rangAt: null };

/** One check. ring: how many times it has rung today with this one, or null when it does not ring. */
export function stepRule(r: AlertRule, state: RuleState, holds: boolean, now: number): { state: RuleState; ring: number | null } {
  const day = istDate(now);
  if (!holds) return { state: state.armed || !r.rearm ? state : { ...state, armed: true }, ring: null };
  const daily = r.type === 'pct_move' || r.type === 'time';
  if (!state.armed || (daily && state.day === day)) return { state, ring: null };
  const n = state.day === day ? state.n + 1 : 1;
  return { state: { armed: false, day, n, rangAt: now }, ring: n };
}

/** "INFY at or above ₹1,500.00" */
export function ruleText(r: AlertRule): string {
  switch (r.type) {
    case 'above':
      return `${r.name} at or above ${formatRupees(toPaise(r.price_rupees))}`;
    case 'below':
      return `${r.name} at or below ${formatRupees(toPaise(r.price_rupees))}`;
    case 'pct_move':
      return `${r.name} ${r.direction === 'any' ? 'up or down' : r.direction} ${r.pct}% from yesterday's last price`;
    case 'time':
      return `Every market day at ${r.at}`;
  }
}
export function rangText(r: AlertRule, s: RuleSight): string {
  if (r.type === 'time') return `Your alert: it is past ${r.at}.`;
  return `Your alert: ${ruleText(r)}. Price now ${formatRupees(s.price!)}.`;
}
