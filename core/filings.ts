// O21: filings from NSE's public feeds. Their text is data (N6): it is read as plain text, cut, and never as HTML or as an instruction.
import { fromIst } from './time.ts';

export const FEEDS = ['announcements', 'board', 'results'] as const;
export type FeedName = (typeof FEEDS)[number];
export const FILING_TAGS = ['results', 'dividend', 'split or bonus', 'fund raising', 'board meeting', 'other'] as const;
export type FilingTag = (typeof FILING_TAGS)[number];
/** Most characters of a title or a text that are kept. */
export const MAX_FILING_TEXT = 200;

export interface FeedItem {
  title: string;
  text: string;
  link: string | null;
  ts: number;
  /** The day of the meeting, only in the Board Meetings feed. */
  meeting: string | null;
  tag: FilingTag;
  /** Every word as it stood before the cut, for telling two items apart. */
  raw: string;
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
/** "09-Jan-2027" as 2027-01-09, or null. */
export function feedDay(text: string): string | null {
  const m = /^(\d{1,2})-([a-z]{3})-(\d{4})$/i.exec(text.trim());
  const month = m ? MONTHS.indexOf(m[2]!.toLowerCase()) + 1 : 0;
  if (!m || month === 0) return null;
  const day = `${m[3]}-${String(month).padStart(2, '0')}-${m[1]!.padStart(2, '0')}`;
  const at = new Date(`${day}T00:00:00Z`);
  return Number.isNaN(at.getTime()) || at.toISOString().slice(0, 10) !== day ? null : day;
}
/** "01-Jan-2027 18:43:39" in IST, or null. */
export function feedTime(text: string): number | null {
  const m = /^(\S+)\s+([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/.exec(text.trim());
  const day = m && feedDay(m[1]!);
  return m && day ? fromIst(day, `${m[2]}:${m[3]}`) + Number(m[4] ?? 0) * 1000 : null;
}

const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
/** The words of an XML element. Tags inside stay as the letters they are. */
function plain(inner: string): string {
  const cdata = /^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/.exec(inner);
  const text = (cdata ? cdata[1]! : inner).replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|([a-z]+));/gi, (all, dec: string | undefined, hex: string | undefined, name: string | undefined) => {
    if (name) return NAMED[name.toLowerCase()] ?? all;
    const code = dec ? Number(dec) : parseInt(hex!, 16);
    return code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : '';
  });
  // Also the marks that turn text around on the screen.
  return text.replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ').trim();
}
const part = (xml: string, name: string): string | null => {
  const m = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'i').exec(xml);
  return m ? plain(m[1]!) : null;
};
const cut = (text: string): string => ([...text].length > MAX_FILING_TEXT ? `${[...text].slice(0, MAX_FILING_TEXT - 1).join('')}…` : text);

/** NSE's own sites. Since 2 Jan 2027 the first sends its visitors on to the second. */
const NSE_SITES = ['nseindia.com', 'nseindia.in'];
/** Only NSE's own pages, over https. */
export function safeLink(link: string | null): string | null {
  if (!link || !link.startsWith('https://') || !URL.canParse(link)) return null;
  const u = new URL(link);
  return NSE_SITES.some((s) => u.hostname === s || u.hostname.endsWith(`.${s}`)) && u.username === '' && u.password === '' && u.port === '' ? u.href : null;
}
const WORDS: [FilingTag, string[]][] = [
  ['results', ['financial result', 'results']], ['dividend', ['dividend']], ['split or bonus', ['split', 'bonus']],
  ['fund raising', ['fund rais', 'qip', 'rights issue']], ['board meeting', ['board meeting']],
];
export function tagOf(words: string): FilingTag {
  const low = words.toLowerCase();
  return WORDS.find(([, list]) => list.some((w) => low.includes(w)))?.[0] ?? 'other';
}

/** Every item, or why the feed cannot be used. Nothing is guessed from a broken one. */
export function readFeed(feed: FeedName, xml: string): { ok: true; items: FeedItem[] } | { ok: false; why: string } {
  // NSE puts an empty element between the two closing tags.
  if (!/<rss[\s>]/i.test(xml) || !/<channel[\s>]/i.test(xml) || !/<\/channel>\s*(?:<\w+\s*\/>\s*)*<\/rss>\s*$/i.test(xml)) return { ok: false, why: 'it is not a list of filings' };
  const items: FeedItem[] = [];
  const blocks = [...xml.matchAll(/<item(?:\s[^>]*)?>([\s\S]*?)<\/item>/gi)];
  if (blocks.length !== [...xml.matchAll(/<item[\s>]/gi)].length) return { ok: false, why: 'a filing in it is cut off' };
  for (const [, inner] of blocks) {
    const [title, text, link, when] = [part(inner!, 'title'), part(inner!, 'description') ?? '', part(inner!, 'link'), part(inner!, 'pubDate')];
    const ts = when === null ? null : feedTime(when);
    if (!title || ts === null) return { ok: false, why: 'a filing in it has no readable name or time' };
    // Every item of this feed is a result, and its words do not say so.
    const tag = feed === 'results' ? 'results' : tagOf(`${title} ${text}`);
    const meeting = feed === 'board' ? feedDay(/meeting date\s*:\s*([^|]+)/i.exec(text)?.[1] ?? '') : null;
    if (feed === 'board' && tag === 'results' && meeting === null) return { ok: false, why: 'a results meeting in it has no readable date' };
    items.push({ title: cut(title), text: cut(text), link: safeLink(link), ts, meeting, tag, raw: [title, text, link, when].join('\n') });
  }
  return { ok: true, items };
}

/** So "Infosys Limited" and "INFOSYS LTD." are the same company. */
export const companyKey = (name: string): string => name.toLowerCase().replaceAll('&', ' and ').replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter((w, i) => !(w === 'limited' || w === 'ltd' || (w === 'the' && i === 0))).join(' ');

/** NSE's list of companies as symbol by company name, or null when it does not look like that list. A name that two companies share is left out. */
export function readCompanies(csv: string): Map<string, string> | null {
  const [head, ...lines] = csv.split(/\r?\n/);
  if (!/^\s*SYMBOL\s*,\s*NAME OF COMPANY\s*,/i.test(head ?? '')) return null;
  const found = new Map<string, string>();
  const shared = new Set<string>();
  for (const line of lines) {
    const m = /^\s*([A-Z0-9&-]{1,20})\s*,\s*("(?:[^"]|"")*"|[^,]*),/.exec(line);
    const key = m ? companyKey(m[2]!.replace(/^"|"$/g, '').replaceAll('""', '"')) : '';
    if (!m || key === '') continue;
    if (found.has(key) && found.get(key) !== m[1]) shared.add(key);
    found.set(key, m[1]!);
  }
  for (const key of shared) found.delete(key);
  return found.size > 0 ? found : null;
}
/** An announcement often starts with the symbol: "INFY      : Infosys Limited has informed the Exchange..." */
export const symbolInText = (text: string): string | null => /^([A-Z0-9&-]{1,20})\s*:\s/.exec(text)?.[1] ?? null;
/** NSE puts the symbol in the name of a filed document: .../corporate/INFY_01012027184134_Notice.pdf */
export const symbolInLink = (link: string | null): string | null => /\/corporate\/([A-Z0-9&-]{1,20})_\d{8,}/.exec(link?.replaceAll('%26', '&') ?? '')?.[1] ?? null;
