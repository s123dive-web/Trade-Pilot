// Reads Kite's instruments CSV. Lot sizes and expiry dates come only from here (U1, U2).
import { toPaise } from '../../core/money.ts';
import type { Exchange, Instrument } from '../../core/types.ts';

const COLUMNS = ['instrument_token', 'tradingsymbol', 'name', 'expiry', 'strike', 'tick_size', 'lot_size', 'instrument_type', 'segment', 'exchange'] as const;
type Row = Record<(typeof COLUMNS)[number], string>;

/** What each index is called in the list. */
export const INDEX_ROWS: Record<string, { exchange: 'NSE' | 'BSE'; symbol: string; options: 'NFO' | 'BFO' }> = {
  NIFTY: { exchange: 'NSE', symbol: 'NIFTY 50', options: 'NFO' },
  BANKNIFTY: { exchange: 'NSE', symbol: 'NIFTY BANK', options: 'NFO' },
  SENSEX: { exchange: 'BSE', symbol: 'SENSEX', options: 'BFO' },
};

function splitLine(line: string): string[] {
  if (!line.includes('"')) return line.split(',');
  return [...line.matchAll(/(?:^|,)(?:"((?:[^"]|"")*)"|([^,]*))/g)].map((m) => (m[1] !== undefined ? m[1].replaceAll('""', '"') : (m[2] ?? '')));
}

function* rows(csv: string): Generator<Row> {
  const lines = csv.split(/\r?\n/);
  const head = splitLine(lines[0] ?? '');
  const at = COLUMNS.map((c) => head.indexOf(c));
  if (at.includes(-1)) throw new Error('The instruments list does not have the expected columns');
  for (const line of lines.slice(1)) {
    if (line === '') continue;
    const cells = splitLine(line);
    yield Object.fromEntries(COLUMNS.map((c, i) => [c, cells[at[i]!] ?? ''])) as Row;
  }
}

const wholeAbove0 = (s: string): number => (/^\d+$/.test(s) ? Number(s) : 0);

export interface InstrumentBook {
  stocks: Map<string, Instrument>;
  indices: Map<string, Instrument>;
  options: Instrument[];
  /** Index name to why its options cannot be used. */
  broken: Map<string, string>;
}

/** Keeps only what the watchlist needs. A bad value is kept as 0, and later steps refuse it with a reason. */
export function readInstruments(lists: string[], want: { stocks: string[]; indices: string[] }): InstrumentBook {
  const book: InstrumentBook = { stocks: new Map(), indices: new Map(), options: [], broken: new Map() };
  const stocks = new Set(want.stocks);
  for (const csv of lists) {
    for (const r of rows(csv)) {
      const token = wholeAbove0(r.instrument_token);
      const base = { id: `${r.exchange}:${r.tradingsymbol}`, token, symbol: r.tradingsymbol, exchange: r.exchange as Exchange };
      const tickPaise = Number(r.tick_size) > 0 ? toPaise(Number(r.tick_size)) : 0;
      if (r.segment === 'NSE' && r.instrument_type === 'EQ' && stocks.has(r.tradingsymbol)) {
        book.stocks.set(r.tradingsymbol, { ...base, kind: 'STOCK', underlying: r.tradingsymbol, lotSize: 1, tickPaise });
        continue;
      }
      for (const name of want.indices) {
        const index = INDEX_ROWS[name]!;
        if (r.segment === 'INDICES' && r.exchange === index.exchange && r.tradingsymbol === index.symbol) {
          // An index is only watched, never traded, so its lot and tick are not used.
          book.indices.set(name, { ...base, kind: 'INDEX', underlying: name, lotSize: 1, tickPaise: 5 });
        }
        if (r.segment === `${index.options}-OPT` && r.name === name && (r.instrument_type === 'CE' || r.instrument_type === 'PE')) {
          const strike = Number(r.strike);
          if (!/^\d{4}-\d{2}-\d{2}$/.test(r.expiry) || Number.isNaN(Date.parse(r.expiry)) || !(strike > 0) || token === 0) {
            // Leaving out one bad row could pick the wrong strike or expiry, so the whole index stops.
            book.broken.set(name, `${name} option ${r.tradingsymbol} has no readable expiry, strike or token in the instruments list`);
            continue;
          }
          book.options.push({ ...base, kind: 'OPTION', underlying: name, lotSize: wholeAbove0(r.lot_size), tickPaise, expiry: r.expiry, strikePaise: toPaise(strike), optionType: r.instrument_type });
        }
      }
    }
  }
  return book;
}

/** O20: every NSE stock that has a futures contract, as it is traded on the NSE itself. The symbol of a future's stock stands in its name column (U13). */
export function stocksWithFutures(nse: string, nfo: string): { symbol: string; token: number }[] {
  const names = new Set<string>();
  for (const r of rows(nfo)) if (r.instrument_type === 'FUT' && r.segment === 'NFO-FUT' && r.name !== '') names.add(r.name);
  const found = new Map<string, number>();
  for (const r of rows(nse)) {
    const token = wholeAbove0(r.instrument_token);
    if (r.segment === 'NSE' && r.instrument_type === 'EQ' && names.has(r.tradingsymbol) && token > 0) found.set(r.tradingsymbol, token);
  }
  return [...found].map(([symbol, token]) => ({ symbol, token })).sort((a, b) => (a.symbol < b.symbol ? -1 : 1));
}
