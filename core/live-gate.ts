// O7: the seven things that must all be true before a real order can open a trade.
import { DAY, dayWords, istDate, istDateTime, nextSixAm } from './time.ts';
import type { Limits } from './types.ts';

export type LiveCheckId = 'L1' | 'L2' | 'L3' | 'L4' | 'L5' | 'L6' | 'L7';
export interface LiveCheck {
  id: LiveCheckId;
  name: string;
  pass: boolean;
  detail: string;
}
export const LIVE_PHRASE = 'TRADE REAL MONEY';
export const CHARGES_MAX_AGE_DAYS = 90;
export const MIN_PAPER_SESSIONS = 10;
export const MIN_PAPER_TRADES = 30;

export interface LiveGateInput {
  now: number;
  enabled: boolean;
  charges: { missing: string[]; verifiedOn: string | null };
  limits: { [K in keyof Limits]: number | null };
  paper: { sessions: number; trades: number; seen: boolean };
  staticIp: { recorded: string; check: { ip: string; ts: number } | null };
  loggedIn: boolean;
  /** When the owner last typed the phrase, or null. */
  phraseAt: number | null;
}

/** A phrase counts until the next 06:00 IST. */
export const phraseHolds = (phraseAt: number | null, now: number): boolean => phraseAt !== null && phraseAt <= now && now < nextSixAm(phraseAt);

export function liveChecks(i: LiveGateInput): LiveCheck[] {
  const { missing, verifiedOn } = i.charges;
  // Days, not hours: a file checked today has age 0.
  const age = verifiedOn && missing.length === 0 ? Math.round((Date.parse(istDate(i.now)) - Date.parse(verifiedOn)) / DAY) : NaN;
  const empty = Object.values(i.limits).filter((v) => v === null).length;
  const { recorded, check } = i.staticIp;
  const checkedToday = check !== null && istDate(check.ts) === istDate(i.now);
  const enough = i.paper.sessions >= MIN_PAPER_SESSIONS && i.paper.trades >= MIN_PAPER_TRADES;
  return [
    { id: 'L1', name: 'Live trading allowed on the server', pass: i.enabled, detail: i.enabled ? 'LIVE_TRADING_ENABLED is true.' : 'LIVE_TRADING_ENABLED is not set to true on the server.' },
    {
      id: 'L2', name: `Charges checked within ${CHARGES_MAX_AGE_DAYS} days`, pass: age >= 0 && age <= CHARGES_MAX_AGE_DAYS,
      detail: missing.length > 0 ? 'config/charges.json is not filled in.' : age < 0 ? `verified_on is ${dayWords(verifiedOn!)}, which is in the future.` : `Checked on ${dayWords(verifiedOn!)}, ${age} days ago.`,
    },
    { id: 'L3', name: 'All LIVE limits entered', pass: empty === 0, detail: empty === 0 ? 'You entered every limit.' : `${empty} of ${Object.keys(i.limits).length} are empty. Fill in LIVE limits above.` },
    {
      id: 'L4', name: `${MIN_PAPER_SESSIONS} PAPER days, ${MIN_PAPER_TRADES} closed trades, results seen`, pass: enough && i.paper.seen,
      detail: `${i.paper.sessions} days with a closed trade, ${i.paper.trades} closed trades.${enough ? (i.paper.seen ? ' You opened the PAPER results.' : ' Now open Results and look at PAPER.') : ''}`,
    },
    {
      id: 'L5', name: 'Server address is your static IP', pass: recorded !== '' && checkedToday && check.ip === recorded,
      detail: recorded === '' ? 'Enter your static IP on Connect.' : !checkedToday ? 'Not checked today. Press "Check the server address" on Connect.' : check.ip === recorded ? `Checked today at ${istDateTime(check.ts).slice(11)}.` : `The server used ${check.ip}, but you entered ${recorded}.`,
    },
    { id: 'L6', name: 'Logged in to Zerodha today', pass: i.loggedIn, detail: i.loggedIn ? 'Logged in.' : 'Log in on Connect.' },
    { id: 'L7', name: 'Phrase typed today', pass: phraseHolds(i.phraseAt, i.now), detail: phraseHolds(i.phraseAt, i.now) ? 'Typed today. It ends at 06:00 IST.' : 'Type it below.' },
  ];
}
