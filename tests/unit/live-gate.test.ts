// O7, S9 and S10: what must be true before a real order, checked on the mock Kite. All values are made-up.
import { readdirSync, readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { liveChecks, phraseHolds, type LiveCheckId, type LiveGateInput } from '../../core/live-gate.ts';
import { fromIst } from '../../core/time.ts';
import type { Instrument } from '../../core/types.ts';
import { KiteHttp } from '../../brokers/kite/http.ts';
import type { OrderRequest } from '../../brokers/types.ts';
import type { Position } from '../../engine/types.ts';
import { openLiveBroker } from '../../server/live.ts';
import { validPostback } from '../../server/postback.ts';
import { STOCK } from '../fixtures/harness.ts';
import { closedPosition, LIVE_LIMITS, liveServer, STATIC_IP } from '../fixtures/live.ts';
import { mockKite } from '../fixtures/mock-kite.ts';

const closers: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const c of closers.splice(0)) await c();
});
const live = async (o: Parameters<typeof liveServer>[0] = {}) => {
  const s = await liveServer(o);
  closers.push(s.close);
  return s;
};

const NOW = fromIst('2026-12-22', '10:00');
const GOOD: LiveGateInput = {
  now: NOW, enabled: true, charges: { missing: [], verifiedOn: '2026-12-01' }, limits: LIVE_LIMITS, paper: { sessions: 10, trades: 30, seen: true },
  staticIp: { recorded: STATIC_IP, check: { ip: STATIC_IP, ts: NOW - 1000 } }, loggedIn: true, phraseAt: NOW - 1000,
};
const failing = (over: Partial<LiveGateInput>) => liveChecks({ ...GOOD, ...over }).filter((c) => !c.pass).map((c) => c.id);

describe('O7 live gate: each item alone keeps LIVE shut', () => {
  it('all seven pass together', () => {
    expect(liveChecks(GOOD).map((c) => [c.id, c.pass])).toEqual((['L1', 'L2', 'L3', 'L4', 'L5', 'L6', 'L7'] as const).map((id) => [id, true]));
  });
  it('L1: the server flag is off, and only the exact word true turns it on', async () => {
    expect(failing({ enabled: false })).toEqual(['L1']);
    for (const value of ['', 'false', 'TRUE', '1', 'yes']) {
      const s = await live({ env: { LIVE_TRADING_ENABLED: value } });
      expect(await s.goLive()).toEqual({ ok: false, why: expect.stringMatching(/^L1/) });
      expect(s.rt.currentMode().mode).toBe('REPLAY');
    }
  });
  it('L2: charges missing, 91 days old, or dated in the future; 90 days is still fine', () => {
    expect(failing({ charges: { missing: ['stt'], verifiedOn: '2026-12-01' } })).toEqual(['L2']);
    expect(failing({ charges: { missing: ['verified_on'], verifiedOn: null } })).toEqual(['L2']);
    expect(failing({ charges: { missing: [], verifiedOn: '2026-09-22' } })).toEqual(['L2']);
    expect(failing({ charges: { missing: [], verifiedOn: '2026-12-23' } })).toEqual(['L2']);
    expect(failing({ charges: { missing: [], verifiedOn: '2026-09-23' } })).toEqual([]);
  });
  it('L3: one empty LIVE limit is enough', () => {
    for (const k of Object.keys(LIVE_LIMITS)) expect([k, failing({ limits: { ...LIVE_LIMITS, [k]: null } })]).toEqual([k, ['L3']]);
  });
  it('L4: 9 days, 29 trades, or results not seen', () => {
    expect(failing({ paper: { sessions: 9, trades: 30, seen: true } })).toEqual(['L4']);
    expect(failing({ paper: { sessions: 10, trades: 29, seen: true } })).toEqual(['L4']);
    expect(failing({ paper: { sessions: 10, trades: 30, seen: false } })).toEqual(['L4']);
  });
  it('L4: looking at the results before there is enough to see does not count', async () => {
    const s = await live({ history: [10, 29] });
    expect(s.rt.liveInfo().checks[3]).toMatchObject({ id: 'L4', pass: false });
    s.db.savePosition(closedPosition(99, '2026-11-20'));
    expect(s.rt.liveInfo().checks[3]!.detail).toContain('Now open Results');
    s.rt.paperResultsSeen();
    expect(s.rt.liveInfo().checks[3]!.pass).toBe(true);
  });
  it('L5: no address recorded, another address, or checked yesterday', () => {
    expect(failing({ staticIp: { ...GOOD.staticIp, recorded: '' } })).toEqual(['L5']);
    expect(failing({ staticIp: { recorded: STATIC_IP, check: null } })).toEqual(['L5']);
    expect(failing({ staticIp: { recorded: STATIC_IP, check: { ip: '198.51.100.1', ts: NOW } } })).toEqual(['L5']);
    expect(failing({ staticIp: { recorded: STATIC_IP, check: { ip: STATIC_IP, ts: fromIst('2026-12-21', '23:59') } } })).toEqual(['L5']);
  });
  it('L6: no Zerodha login today', async () => {
    expect(failing({ loggedIn: false })).toEqual(['L6']);
    const s = await live();
    await s.rt.kiteLogout();
    expect(await s.goLive()).toEqual({ ok: false, why: expect.stringMatching(/^L6/) });
  });
  it('L7: never typed, typed before 06:00, or typed wrong', async () => {
    expect(failing({ phraseAt: null })).toEqual(['L7']);
    expect(failing({ phraseAt: fromIst('2026-12-22', '05:59') })).toEqual(['L7']);
    expect(phraseHolds(fromIst('2026-12-22', '06:00'), fromIst('2026-12-23', '05:59'))).toBe(true);
    const s = await live();
    for (const phrase of [undefined, '', 'trade real money', 'TRADE REAL MONEY ', 1]) expect(await s.rt.switchMode('LIVE', phrase)).toMatchObject({ ok: false });
    expect(s.rt.currentMode().mode).toBe('REPLAY');
    expect(await s.goLive()).toEqual({ ok: true });
    expect(s.rt.currentMode()).toEqual({ mode: 'LIVE', label: 'Real money' });
  });
  it('LIVE drops back to PAPER at 06:00 IST, and leaving LIVE uses the phrase up', async () => {
    const s = await live();
    await s.goLive();
    s.setTime('05:59', '2026-12-23');
    s.rt.second();
    expect(s.rt.currentMode().mode).toBe('LIVE');
    s.setTime('06:00', '2026-12-23');
    s.rt.second();
    expect(s.rt.currentMode().mode).toBe('PAPER');
    expect(s.rt.liveInfo().checks[6]).toMatchObject({ id: 'L7', pass: false });

    const again = await live();
    await again.goLive();
    await again.rt.switchMode('PAPER');
    expect(again.rt.liveInfo().checks[6]!.pass).toBe(false);
    expect(await again.rt.switchMode('LIVE')).toMatchObject({ ok: false });
  });
  it('D55: the tuned values cannot be picked while LIVE is on, the default ones can, and LIVE limits never change', async () => {
    const s = await live();
    expect(await s.goLive()).toMatchObject({ ok: true });
    const before = structuredClone(s.rt.getSettings());
    expect(s.rt.changeStrategy('tuned', undefined).errors).toHaveProperty('use');
    expect(s.rt.getSettings()).toEqual(before);
    expect(s.rt.changeStrategy('default', undefined).errors).toEqual({});
    await s.rt.switchMode('PAPER');
    expect(s.rt.changeStrategy('tuned', undefined).errors).toEqual({});
    expect(s.rt.getSettings().live).toEqual(before.live);
  });
  it('S6: a LIVE limit cannot be emptied while LIVE is on', async () => {
    const s = await live();
    await s.goLive();
    expect(s.rt.changeSetting('live', { ...LIVE_LIMITS, capital_rupees: null }).errors).toEqual({ capital_rupees: 'Cannot be empty while LIVE is on' });
    expect(s.rt.changeSetting('live', { ...LIVE_LIMITS, capital_rupees: 100_000 }).errors).toEqual({});
  });
});

describe('S10: one door to real orders', () => {
  // Windows lists files with a backslash. The names below are written with a forward slash on every system.
  const files = ['core', 'engine', 'brokers', 'server', 'ai', 'scripts'].flatMap((d) => (readdirSync(d, { recursive: true }) as string[]).filter((f) => f.endsWith('.ts')).map((f) => `${d}/${f.replaceAll('\\', '/')}`));
  const having = (re: RegExp) => files.filter((f) => re.test(readFileSync(f, 'utf8'))).sort();
  it('only orders.ts names an order address, only live.ts imports it, and only the runtime opens the door, once', () => {
    expect(files.length).toBeGreaterThan(30);
    expect(having(/['"`]\/(orders|gtt|portfolio|margins|user\/margins)/)).toEqual(['brokers/kite/orders.ts']);
    expect(having(/from '[^']*\/orders\.ts'|KiteBroker\(/)).toEqual(['server/live.ts']);
    expect(having(/\bimport\(|\brequire\(|kiteconnect['"]/)).toEqual([]);
    expect(having(/openLiveBroker/)).toEqual(['server/live.ts', 'server/runtime.ts']);
    expect(readFileSync('server/runtime.ts', 'utf8').match(/openLiveBroker\(/g)).toHaveLength(1);
    expect(having(/\.http\.send\(/)).toEqual(['brokers/kite/api.ts', 'brokers/kite/orders.ts']);
    expect(having(/\bfetch\(|new WebSocket\(|node:https?['"]/)).toEqual(['brokers/kite/http.ts', 'brokers/kite/ticker.ts', 'server/runtime.ts']);
  });
  it('the repo ships with live trading off', () => {
    expect(readFileSync('.env.example', 'utf8')).toMatch(/^LIVE_TRADING_ENABLED=$/m);
    expect(having(/LIVE_TRADING_ENABLED'\] === 'true'/)).toEqual(['server/env.ts']);
  });

  const door = async (over: Partial<LiveGateInput> = {}, open: Position[] = []) => {
    const k = await mockKite();
    closers.push(k.close);
    k.accessTokens.add('good');
    return { k, broker: openLiveBroker({ http: new KiteHttp({ root: k.env.KITE_API_ROOT, apiKey: k.apiKey, now: Date.now, steady: () => performance.now() }), accessToken: () => 'good', onRefused: () => undefined, checks: () => liveChecks({ ...GOOD, ...over }), open: () => open }) };
  };
  const buy: OrderRequest = { tag: 'TPabc', instrument: STOCK, side: 'BUY', qty: 5, type: 'LIMIT', product: 'MIS', validity: 'DAY', limitPaise: 150000 };
  it('with any one item missing, an opening order never leaves the server', async () => {
    const holes: Record<LiveCheckId, Partial<LiveGateInput>> = {
      L1: { enabled: false }, L2: { charges: { missing: ['x'], verifiedOn: null } }, L3: { limits: { ...LIVE_LIMITS, capital_rupees: null } }, L4: { paper: { sessions: 0, trades: 0, seen: false } },
      L5: { staticIp: { recorded: '', check: null } }, L6: { loggedIn: false }, L7: { phraseAt: null },
    };
    for (const [id, over] of Object.entries(holes)) {
      const { k, broker } = await door(over);
      await expect(broker.placeOrder(buy)).rejects.toThrow(`live gate ${id}`);
      expect(k.requests).toEqual([]);
    }
    const { k, broker } = await door();
    await expect(broker.placeOrder(buy)).resolves.toMatchObject({ orderId: expect.any(String) });
    expect(k.orderCalls()).toEqual(['POST']);
  });
  it('options are never sold to open and no trade is opened at MARKET, even with the gate open', async () => {
    const { k, broker } = await door();
    const ce: Instrument = { ...STOCK, id: 'NFO:NIFTY26D2924000CE', symbol: 'NIFTY26D2924000CE', exchange: 'NFO', kind: 'OPTION', lotSize: 65 };
    await expect(broker.placeOrder({ ...buy, instrument: ce, side: 'SELL', qty: 65 })).rejects.toThrow('only ever bought');
    await expect(broker.placeOrder({ ...buy, type: 'MARKET', marketProtection: -1 })).rejects.toThrow('LIMIT');
    expect(k.requests).toEqual([]);
  });
  it('closing what the app opened works with the gate shut, but not one unit more', async () => {
    const open = [{ ...closedPosition(1, '2026-12-22', { mode: 'LIVE' }), state: 'OPEN' as const, filledQty: 5, exitedQty: 0 }];
    const { k, broker } = await door({ enabled: false }, open);
    await expect(broker.placeOrder({ ...buy, side: 'SELL', qty: 6 })).rejects.toThrow('live gate L1');
    await expect(broker.placeOrder(buy)).rejects.toThrow('live gate L1');
    expect(k.requests).toEqual([]);
    await broker.placeOrder({ ...buy, side: 'SELL', type: 'MARKET', marketProtection: -1 });
    expect(k.state.orders).toMatchObject([{ transaction_type: 'SELL', order_type: 'MARKET', market_protection: -1, product: 'MIS', quantity: 5 }]);
  });
});

describe('S9: postbacks', () => {
  it('accepts only a message with the right checksum, in any content type, without a login', async () => {
    const s = await live();
    const good = s.kite.postback(s.kite.addOrder({ exchange: 'NSE', tradingsymbol: 'MADEUP', transaction_type: 'BUY', quantity: 1 }));
    const send = (payload: string, type = 'application/json') => s.app.inject({ method: 'POST', url: '/kite/postback', payload, headers: { 'content-type': type } });
    expect((await send(JSON.stringify(good))).statusCode).toBe(200);
    expect((await send(JSON.stringify(good), 'text/plain')).statusCode).toBe(200);
    const bad: unknown[] = [
      { ...good, order_id: '999' }, { ...good, order_timestamp: '2026-12-22 00:00:00' }, { ...good, checksum: '0'.repeat(64) }, { ...good, checksum: good.checksum.slice(1) }, { ...good, checksum: undefined }, { ...good, order_id: [good.order_id] }, null, [], 'x',
    ];
    for (const b of bad) expect((await send(JSON.stringify(b) ?? '')).statusCode).toBe(403);
    expect((await send('{not json')).statusCode).toBe(403);
    expect((await send('x'.repeat(20_000))).statusCode).toBe(413);
    expect(s.db.positions('LIVE')).toEqual([]);
  });
  it('a checksum made with another secret fails', () => {
    expect(validPostback({ order_id: '1', order_timestamp: '2026-12-22 09:24:25', checksum: 'a'.repeat(64) }, 'made-up')).toBe(false);
  });
});
