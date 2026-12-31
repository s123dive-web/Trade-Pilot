// O7: the seven things that must all be true before a real order can open a trade.
import { DAY, dayWords, istDate, istDateTime, nextSixAm } from './time.ts';
import { formatRupees } from './money.ts';
import type { Limits, SignalConfig } from './types.ts';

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
/** D93: with no more LIVE capital than this, the owner let LIVE start without the PAPER result. Stocks only. */
export const UNPROVEN_MAX_RUPEES = 50_000;
export const UNPROVEN_SINCE = '2026-12-31';

/** The entry rules as one text, so two sets can be compared (D56). */
export const rulesOf = (s: SignalConfig): string => Object.entries(s).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => `${k}=${v}`).join(' ');

/** L4. Only trades made with the rules, stop-loss and target that LIVE would use are in the first three. */
export interface PaperRecord {
  sessions: number;
  trades: number;
  /** After charges, in paise. */
  net: number;
  /** Closed PAPER trades made with other rules, with the hourly profit check set the other way, or under a PAPER test. */
  others: number;
  /** The daily switch between two sets is on (D59). It is for PAPER only. */
  switching: boolean;
  /** Set while default and tuned are both ticked: the set this record is about, the weaker one. Both need a record of their own (D104). */
  of?: string;
  /** A PAPER test is on (O13). Trades opened under one are in `others`. */
  testing: boolean;
  seen: boolean;
}

/** PAPER has the days, the trades and the profit, and the owner has seen them. */
export const paperProven = (p: PaperRecord): boolean => p.sessions >= MIN_PAPER_SESSIONS && p.trades >= MIN_PAPER_TRADES && p.net > 0 && p.seen;

export interface LiveGateInput {
  now: number;
  enabled: boolean;
  charges: { missing: string[]; verifiedOn: string | null };
  limits: { [K in keyof Required<Limits>]: number | null };
  paper: PaperRecord;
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
  const { sessions, trades, net, others, seen, switching, of, testing } = i.paper;
  const enough = sessions >= MIN_PAPER_SESSIONS && trades >= MIN_PAPER_TRADES;
  const paperNext = !enough ? '' : net <= 0 ? ' LIVE stays locked until that result is above zero.' : seen ? ' You opened the PAPER results.' : ' Now open Results and look at PAPER.';
  const proven = paperProven(i.paper);
  // An empty capital is for L3 to report.
  const small = (i.limits.capital_rupees ?? 0) <= UNPROVEN_MAX_RUPEES;
  const most = formatRupees(UNPROVEN_MAX_RUPEES * 100, 0);
  const counted = `${of ? `The ${of} rules, the weaker of the two: ` : ''}${sessions} days with a closed trade, ${trades} closed trades, net ${formatRupees(net)} after charges.`;
  const notCounted = others > 0 ? ` Not counted: ${others} closed with other entry rules, stop-loss or target than LIVE would use, with the hourly profit check set the other way, or in a PAPER test.` : '';
  return [
    { id: 'L1', name: 'Live trading allowed on the server', pass: i.enabled, detail: i.enabled ? 'LIVE_TRADING_ENABLED is true.' : 'LIVE_TRADING_ENABLED is not set to true on the server.' },
    {
      id: 'L2', name: `Charges checked within ${CHARGES_MAX_AGE_DAYS} days`, pass: age >= 0 && age <= CHARGES_MAX_AGE_DAYS,
      detail: missing.length > 0 ? 'config/charges.json is not filled in.' : age < 0 ? `verified_on is ${dayWords(verifiedOn!)}, which is in the future.` : `Checked on ${dayWords(verifiedOn!)}, ${age} days ago.`,
    },
    { id: 'L3', name: 'All LIVE limits entered', pass: empty === 0, detail: empty === 0 ? 'You entered every limit.' : `${empty} of ${Object.keys(i.limits).length} are empty. Fill in LIVE limits above.` },
    {
      id: 'L4', name: `PAPER made money with these rules (${MIN_PAPER_SESSIONS} days, ${MIN_PAPER_TRADES} closed trades, results seen), or LIVE capital is at most ${most}`, pass: !switching && !testing && (proven || small),
      detail: switching ? 'The app switches between the tuned and the default values each day, which is for PAPER only. Pick one set above first.' : testing ? 'A PAPER test is on. Turn it off in Settings first.' : proven ? `${counted}${paperNext}${notCounted}`
        : small ? `PAPER has not shown that these rules make money. You chose on ${dayWords(UNPROVEN_SINCE)} to allow LIVE without that, with at most ${most} and stocks only. PAPER so far: ${counted}${notCounted}`
        : `${counted}${paperNext} Without that, LIVE needs a capital of ${most} or less in LIVE limits.${notCounted}`,
    },
    {
      id: 'L5', name: 'Server address is your static IP', pass: recorded !== '' && checkedToday && check.ip === recorded,
      detail: recorded === '' ? 'Enter your static IP on Connect.' : !checkedToday ? 'Not checked today. Press "Check the server address" on Connect.' : check.ip === recorded ? `Checked today at ${istDateTime(check.ts).slice(11)}.` : `The server used ${check.ip}, but you entered ${recorded}.`,
    },
    { id: 'L6', name: 'Logged in to Zerodha today', pass: i.loggedIn, detail: i.loggedIn ? 'Logged in.' : 'Log in on Connect.' },
    { id: 'L7', name: 'Phrase typed today', pass: phraseHolds(i.phraseAt, i.now), detail: phraseHolds(i.phraseAt, i.now) ? 'Typed today. It ends at 06:00 IST.' : 'Type it below.' },
  ];
}
