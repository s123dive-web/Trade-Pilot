// IST time rules. No clock here: every function takes the time.

export const MINUTE = 60_000;
export const DAY = 24 * 60 * MINUTE;
export const CANDLE_MS = 15 * MINUTE;
const IST_OFFSET = 330 * MINUTE;

export const SESSION_OPEN = 9 * 60 + 15;
export const SESSION_CLOSE = 15 * 60 + 30;
const TOKEN_EXPIRY = 6 * 60;

export function istDate(ts: number): string {
  return new Date(ts + IST_OFFSET).toISOString().slice(0, 10);
}
export function istTime(ts: number): string {
  return new Date(ts + IST_OFFSET).toISOString().slice(11, 16);
}
/** The Monday of that day's week. */
export function weekStart(date: string): string {
  const ts = Date.parse(date);
  return new Date(ts - ((new Date(ts).getUTCDay() + 6) % 7) * DAY).toISOString().slice(0, 10);
}
export function istDateTime(ts: number): string {
  return `${istDate(ts)} ${istTime(ts)}`;
}
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** '2026-12-05' to '5 Dec 2026'. */
export function dayWords(date: string): string {
  const [y, m, d] = date.split('-').map(Number);
  return `${d} ${MONTHS[m! - 1]} ${y}`;
}
/** '5 Dec, 09:15' in IST. */
export function shortTime(ts: number): string {
  return `${dayWords(istDate(ts)).slice(0, -5)}, ${istTime(ts)}`;
}
/** Milliseconds since IST midnight. */
export function istMsOfDay(ts: number): number {
  return (((ts + IST_OFFSET) % DAY) + DAY) % DAY;
}
export function istWeekday(ts: number): number {
  return new Date(ts + IST_OFFSET).getUTCDay();
}
/** 'YYYY-MM-DD' and 'HH:MM' in IST to UTC milliseconds. */
export function fromIst(date: string, time: string): number {
  const ts = Date.parse(`${date}T${time.length === 5 ? `${time}:00` : time}Z`);
  if (Number.isNaN(ts)) throw new Error(`Not a valid IST date and time: ${date} ${time}`);
  return ts - IST_OFFSET;
}
export function parseHhmm(value: string): number {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(value);
  if (!m) throw new Error(`Not a valid HH:MM time: ${value}`);
  return Number(m[1]) * 60 + Number(m[2]);
}

export const candleClose = (start: number): number => start + CANDLE_MS;

/** O2: a signal counts only if its candle closes inside the window, both ends included. */
export function inEntryWindow(closeTs: number, from: string, to: string): boolean {
  const t = istMsOfDay(closeTs);
  return t >= parseHhmm(from) * MINUTE && t <= parseHhmm(to) * MINUTE;
}

/** G8: from this moment every open position is closed. */
export function isSquareOffTime(ts: number, squareOff: string): boolean {
  return istMsOfDay(ts) >= parseHhmm(squareOff) * MINUTE;
}

export function isSessionOpen(ts: number): boolean {
  const t = istMsOfDay(ts);
  return t >= SESSION_OPEN * MINUTE && t < SESSION_CLOSE * MINUTE;
}

/** The next 06:00 IST strictly after ts. The Kite token dies then (C3 item 5). */
export function nextSixAm(ts: number): number {
  const midnight = ts - istMsOfDay(ts);
  const today = midnight + TOKEN_EXPIRY * MINUTE;
  return ts < today ? today : today + DAY;
}

export interface HolidayFile {
  verified_on: string | null;
  covers_from: string | null;
  covers_to: string | null;
  holidays: { date: string; name: string }[];
}
export type DayStatus = { kind: 'TRADING' } | { kind: 'CLOSED'; why: string } | { kind: 'UNKNOWN'; why: string };

/** U8: a day we cannot confirm is UNKNOWN, and UNKNOWN never trades. */
export function dayStatus(ts: number, file: HolidayFile): DayStatus {
  const day = istDate(ts);
  const weekday = istWeekday(ts);
  if (weekday === 0 || weekday === 6) return { kind: 'CLOSED', why: 'Weekend' };
  if (!file.verified_on || !file.covers_from || !file.covers_to) {
    return { kind: 'UNKNOWN', why: 'config/holidays.json is not filled in' };
  }
  if (day < file.covers_from || day > file.covers_to) {
    return { kind: 'UNKNOWN', why: `config/holidays.json does not cover ${day}` };
  }
  const holiday = file.holidays.find((h) => h.date === day);
  return holiday ? { kind: 'CLOSED', why: `Market holiday: ${holiday.name}` } : { kind: 'TRADING' };
}
