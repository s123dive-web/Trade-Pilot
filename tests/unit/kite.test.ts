import { randomBytes } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fromIst, istDateTime } from '../../core/time.ts';
import { KiteApi } from '../../brokers/kite/api.ts';
import { readInstruments } from '../../brokers/kite/instruments.ts';
import { KiteTicker, parseTicks, type Tick } from '../../brokers/kite/ticker.ts';
import { decrypt, encrypt } from '../../server/kite-session.ts';
import { cleanCandles } from '../../server/paper-feed.ts';
import { frame, LISTS, mockKite, packet } from '../fixtures/mock-kite.ts';
import { paperServer } from '../fixtures/paper.ts';

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const c of closers.splice(0)) await c();
});
const kite = async () => {
  const k = await mockKite();
  closers.push(k.close);
  return k;
};
const paper = async (o: Parameters<typeof paperServer>[0]) => {
  const p = await paperServer(o);
  closers.push(p.close);
  return p;
};
const HEAD = 'instrument_token,exchange_token,tradingsymbol,name,last_price,expiry,strike,tick_size,lot_size,instrument_type,segment,exchange';

describe('WebSocket ticks', () => {
  it('reads full, index, quote and ltp packets, and drops what does not fit', () => {
    const quote = Buffer.alloc(44);
    quote.writeUInt32BE(5, 0);
    quote.writeInt32BE(999, 4);
    const ltp = Buffer.alloc(8);
    ltp.writeUInt32BE(6, 0);
    ltp.writeInt32BE(1234, 4);
    const all = frame([packet({ token: 111, ltp: 150000, bid: 149995, ask: 150000 }), packet({ token: 256265, ltp: 2400000 }), quote, ltp, Buffer.alloc(13), packet({ token: 7, ltp: 0, bid: 1, ask: 1 })]);
    expect(parseTicks(all)).toEqual([
      { token: 111, ltp: 150000, bid: 149995, ask: 150000 },
      { token: 256265, ltp: 2400000, bid: null, ask: null },
      { token: 5, ltp: 999, bid: null, ask: null },
      { token: 6, ltp: 1234, bid: null, ask: null },
    ]);
    expect(parseTicks(packet({ token: 1, ltp: 1, bid: 0, ask: 5 }).subarray(0, 1))).toEqual([]);
    expect(parseTicks(all.subarray(0, 100))).toEqual([]);
  });
  it('an empty side of the book is null, not 0', () => {
    expect(parseTicks(frame([packet({ token: 1, ltp: 100, bid: 0, ask: 105 })]))[0]).toMatchObject({ bid: null, ask: 105 });
  });
  it('reconnects after a drop and asks for the same instruments again', async () => {
    const k = await kite();
    k.accessTokens.add('good');
    const ticks: Tick[] = [];
    const t = new KiteTicker({ url: `${k.env.KITE_WS_ROOT}?api_key=${k.apiKey}&access_token=good`, onTicks: (x) => ticks.push(...x), onStatus: () => undefined, onRefused: () => undefined });
    t.subscribe([111]);
    await vi.waitFor(() => expect(k.subscribed.get(111)).toBe('full'));
    k.subscribed.clear();
    k.drop();
    await vi.waitFor(() => expect(t.connected).toBe(false));
    await vi.waitFor(() => expect(k.subscribed.get(111)).toBe('full'), { timeout: 5000 });
    k.tick({ token: 111, ltp: 100, bid: 95, ask: 100 });
    await vi.waitFor(() => expect(ticks).toHaveLength(1));
    t.stop();
  });
});

describe('U1 and U2: instruments list', () => {
  const want = { stocks: ['MADEUP', 'NOTICK', 'GONE'], indices: ['NIFTY', 'SENSEX'] };
  const csv = (rows: string[]) => [HEAD, ...rows].join('\n');
  it('takes lot size, expiry, strike and tick from the file, and keeps only what is watched', () => {
    const b = readInstruments(Object.values(LISTS).map(csv), want);
    expect(b.stocks.get('MADEUP')).toMatchObject({ id: 'NSE:MADEUP', token: 111, tickPaise: 5, lotSize: 1 });
    expect(b.stocks.get('NOTICK')!.tickPaise).toBe(0);
    expect(b.stocks.has('GONE')).toBe(false);
    expect([...b.indices.keys()].sort()).toEqual(['NIFTY', 'SENSEX']);
    expect(b.options.filter((o) => o.underlying === 'NIFTY')).toHaveLength(7);
    expect(b.options.find((o) => o.underlying === 'SENSEX')).toMatchObject({ exchange: 'BFO', lotSize: 20, expiry: '2026-12-24', strikePaise: 8000000 });
  });
  it('one unreadable option row stops that index, because skipping it could pick the wrong contract', () => {
    const bad = LISTS['NFO']!.map((r) => r.replace('2026-12-29,24050', '29-12-2026,24050'));
    expect(readInstruments([csv(bad)], want).broken.get('NIFTY')).toMatch(/no readable expiry/);
  });
  it('refuses a file with other columns', () => {
    expect(() => readInstruments(['a,b,c\n1,2,3'], want)).toThrow(/expected columns/);
  });
});

describe('D14: candles from Kite', () => {
  const day = (d: string, n: number, skip = -1) =>
    Array.from({ length: n }, (_, i) => i).filter((i) => i !== skip).map((i): [string, number, number, number, number, number] => [new Date(fromIst(d, '09:15') + i * 900_000).toISOString(), 100, 101, 99, 100, 10]);
  const at = fromIst('2026-12-22', '10:00') + 5000;
  it('leaves out the candle that is still forming', () => {
    const r = cleanCandles([...day('2026-12-21', 25), ...day('2026-12-22', 4)], at, 5);
    expect(r.missing).toBeNull();
    expect(istDateTime(r.candles.at(-1)!.ts)).toBe('2026-12-22 09:45');
    expect(r.candles).toHaveLength(28);
  });
  it('a missing candle today means no candles at all', () => {
    expect(cleanCandles([...day('2026-12-21', 25), ...day('2026-12-22', 2)], at, 5)).toMatchObject({ candles: [], missing: expect.any(String) });
    expect(cleanCandles(day('2026-12-22', 3, 1), at, 5).candles).toEqual([]);
  });
  it('warm-up stops at an earlier day with a hole, and never goes past the set number of days', () => {
    const raw = [...day('2026-12-17', 25), ...day('2026-12-18', 25, 7), ...day('2026-12-21', 25), ...day('2026-12-22', 3)];
    expect(cleanCandles(raw, at, 5).candles).toHaveLength(28);
    const good = [...day('2026-12-17', 25), ...day('2026-12-18', 25), ...day('2026-12-21', 25), ...day('2026-12-22', 3)];
    expect(cleanCandles(good, at, 2).candles).toHaveLength(53);
  });
  it('impossible prices are refused', () => {
    const raw = day('2026-12-22', 3);
    raw[1] = [raw[1]![0], 100, 90, 99, 100, 1];
    expect(cleanCandles(raw, at, 5).missing).toMatch(/impossible/);
  });
});

describe('S3 and S4: Zerodha session', () => {
  it('AES-256-GCM round trip; a changed byte or another key fails', () => {
    const key = randomBytes(32);
    const sealed = encrypt('made-up-token', key);
    expect(decrypt(sealed, key)).toBe('made-up-token');
    expect(sealed).not.toBe(encrypt('made-up-token', key));
    const bent = Buffer.from(sealed, 'base64');
    bent[bent.length - 1]! ^= 1;
    expect(() => decrypt(bent.toString('base64'), key)).toThrow();
    expect(() => decrypt(sealed, randomBytes(32))).toThrow();
  });
  it('logs in, stores the token encrypted with a masked user ID, and deletes it at 06:00 IST', async () => {
    const p = await paper({ at: '09:00' });
    expect(await p.zerodhaLogin()).toEqual({ ok: true });
    const [token] = p.kite.accessTokens;
    const saved = JSON.stringify(p.db.getKv('kite-session'));
    expect(saved).not.toContain(token);
    expect(saved).not.toContain(p.kite.userId);
    expect(p.rt.connect().kite).toMatchObject({ loggedIn: true, userMasked: '****76', expiresAt: fromIst('2026-12-23', '06:00') });
    p.setTime('05:59', '2026-12-23');
    p.rt.second();
    expect(p.db.getKv('kite-session')).not.toBeNull();
    p.setTime('06:00', '2026-12-23');
    p.rt.second();
    expect(p.db.getKv('kite-session')).toBeNull();
    expect(p.rt.connect().kite.loggedIn).toBe(false);
  });
  it('a login that was not started here is refused, and a state value works once', async () => {
    const p = await paper({ at: '09:00' });
    const token = p.kite.newRequestToken();
    expect(await p.rt.finishKiteLogin(token, 'x'.repeat(32))).toMatchObject({ ok: false });
    const state = new URLSearchParams(new URL(p.rt.startKiteLogin().url!).searchParams.get('redirect_params')!).get('state');
    expect(await p.rt.finishKiteLogin(token, 'y'.repeat(32))).toMatchObject({ ok: false });
    expect(await p.rt.finishKiteLogin(token, state)).toMatchObject({ ok: false });
    expect(p.kite.requests.filter((r) => r.path === '/session/token')).toEqual([]);
  });
  it('a token Kite does not accept gives a clear answer', async () => {
    const p = await paper({ at: '09:00' });
    const state = new URLSearchParams(new URL(p.rt.startKiteLogin().url!).searchParams.get('redirect_params')!).get('state');
    expect(await p.rt.finishKiteLogin('0123456789abcdef', state)).toEqual({ ok: false, why: 'Zerodha said no: Token is invalid or has expired.' });
  });
  it('an error from Kite never carries the token or key', async () => {
    const api = new KiteApi({ root: 'http://127.0.0.1:1', apiKey: 'k3yk3yk3y' });
    const err = (await api.logout('t0kent0ken').catch((e: Error) => e)) as Error;
    expect(`${err.message}${err.stack}${String(err.cause)}`).not.toMatch(/t0ken|k3y/);
  });
});

describe('S10 for now: there is no live order code at all', () => {
  it('no source file names a Kite order address, and only brokers/kite and the IP check use the network', () => {
    const files = ['core', 'engine', 'brokers', 'server', 'ai', 'scripts'].flatMap((d) => (readdirSync(d, { recursive: true }) as string[]).filter((f) => f.endsWith('.ts')).map((f) => `${d}/${f}`));
    expect(files.length).toBeGreaterThan(25);
    const text = (f: string) => readFileSync(f, 'utf8');
    expect(files.filter((f) => /\/orders|\/gtt|\/portfolio|\/margins|kiteconnect['"]/.test(text(f)))).toEqual([]);
    expect(files.filter((f) => /\bfetch\(|new WebSocket\(|node:https?['"]/.test(text(f))).sort()).toEqual(['brokers/kite/api.ts', 'brokers/kite/ticker.ts', 'server/runtime.ts']);
  });
});
