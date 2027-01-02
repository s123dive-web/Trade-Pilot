// O7, S9 and S10: what must be true before a real order, checked on the mock Kite. All values are made-up.
import { readdirSync, readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { liveChecks, paperProven, phraseHolds, type LiveCheckId, type LiveGateInput } from '../../core/live-gate.ts';
import { fromIst } from '../../core/time.ts';
import type { Instrument } from '../../core/types.ts';
import { KiteHttp } from '../../brokers/kite/http.ts';
import type { OrderRequest } from '../../brokers/types.ts';
import type { Position } from '../../engine/types.ts';
import { openLiveBroker } from '../../server/live.ts';
import { loadSettings } from '../../server/settings.ts';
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
  now: NOW, enabled: true, charges: { missing: [], verifiedOn: '2026-12-01' }, limits: LIVE_LIMITS, paper: { sessions: 10, trades: 30, net: 1, others: 0, seen: true, switching: false, testing: false },
  staticIp: { recorded: STATIC_IP, check: { ip: STATIC_IP, ts: NOW - 1000 } }, loggedIn: true, phraseAt: NOW - 1000,
};
/** PAPER as it stood when the owner asked for D93. */
const UNPROVEN = { sessions: 2, trades: 14, net: -2_390_104, others: 48, seen: false, switching: false, testing: false };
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
  it('L4: 9 days, 29 trades, results not seen, or the daily switch on (D59)', () => {
    for (const over of [{ sessions: 9 }, { trades: 29 }, { seen: false }, { switching: true }]) expect(failing({ paper: { ...GOOD.paper, ...over } })).toEqual(['L4']);
  });
  it('L4: PAPER that lost money, or only broke even, keeps LIVE shut', async () => {
    for (const net of [-1, 0]) expect(failing({ paper: { ...GOOD.paper, net } })).toEqual(['L4']);
    const s = await live();
    s.db.savePosition(closedPosition(99, '2026-11-20', { gross: -2900, net: -3000 }));
    expect(s.rt.liveInfo().checks[3]).toMatchObject({ pass: false, detail: expect.stringContaining('until that result is above zero') });
    expect(await s.goLive()).toEqual({ ok: false, why: expect.stringMatching(/^L4/) });
    s.db.savePosition(closedPosition(98, '2026-11-20'));
    expect(await s.goLive()).toEqual({ ok: true });
  });
  it('L4: only PAPER trades made with the rules LIVE would use count, and going back to those rules brings them back', async () => {
    const s = await live();
    const l4 = () => s.rt.liveInfo().checks[3]!;
    expect(l4().pass).toBe(true);
    s.rt.changeStrategy('tuned', undefined);
    expect(l4()).toMatchObject({ pass: false, detail: expect.stringMatching(/^0 days .* Not counted: 30 closed/) });
    s.rt.changeStrategy('default', undefined);
    expect(l4().pass).toBe(true);
    s.rt.changeSetting('live', { ...LIVE_LIMITS, target_pct_stocks: 3 });
    expect(l4().pass).toBe(false);
    // The option limits do not touch stock trades, but the owner has to look at the results again.
    s.rt.changeSetting('live', { ...LIVE_LIMITS, target_pct_options: 60 });
    expect(l4()).toMatchObject({ pass: false, detail: expect.stringContaining('Now open Results') });
    s.rt.changeSetting('live', LIVE_LIMITS);
    // Trades from before the rules were stored have none.
    const { rules: _none, ...old } = closedPosition(50, '2026-11-20');
    s.db.savePosition(old);
    expect(l4()).toMatchObject({ pass: true, detail: expect.stringContaining('Not counted: 1 closed') });
  });
  it('D93: up to ₹50,000 of LIVE capital L4 needs no PAPER result, and says so', () => {
    const at = (capital: number, over: Partial<LiveGateInput['paper']> = {}) => ({ limits: { ...LIVE_LIMITS, capital_rupees: capital }, paper: { ...UNPROVEN, ...over } });
    const l4 = (over: Partial<LiveGateInput>) => liveChecks({ ...GOOD, ...over })[3]!;
    expect(failing(at(50_000))).toEqual([]);
    expect(l4(at(50_000)).detail).toMatch(/^PAPER has not shown that these rules make money\. You chose on .*31 Dec.* with at most ₹50,000 and stocks only\. PAPER so far: 2 days .* 14 closed trades, net −₹23,901\.04/);
    expect(failing(at(50_001))).toEqual(['L4']);
    expect(l4(at(50_001)).detail).toContain('a capital of ₹50,000 or less');
    // Which rules LIVE would use must still be clear.
    for (const over of [{ switching: true }, { testing: true }]) expect(failing(at(50_000, over))).toEqual(['L4']);
    // Every other item still keeps LIVE shut.
    expect(failing({ ...at(50_000), enabled: false, loggedIn: false, phraseAt: null, staticIp: { recorded: '', check: null } })).toEqual(['L1', 'L5', 'L6', 'L7']);
  });
  it('D93: with no PAPER trades LIVE starts at ₹50,000 with the phrase, and not at more', async () => {
    const s = await live({ history: [1, 0] });
    expect(await s.goLive()).toEqual({ ok: false, why: expect.stringMatching(/^L4/) });
    expect(s.rt.changeSetting('live', { ...LIVE_LIMITS, capital_rupees: 50_000 }).errors).toEqual({});
    expect(await s.rt.switchMode('LIVE')).toEqual({ ok: false, why: expect.stringContaining('TRADE REAL MONEY') });
    expect(await s.goLive()).toEqual({ ok: true });
    expect(s.rt.changeSetting('live', { ...LIVE_LIMITS, capital_rupees: 50_001 }).errors).toHaveProperty('capital_rupees');
  });
  it('D59: LIVE cannot start while the daily switch is on, and can again after it', async () => {
    const s = await live();
    expect(s.rt.changeStrategy('switch', undefined).errors).toEqual({});
    expect(s.rt.liveInfo().ready).toBe(false);
    expect(await s.goLive()).toEqual({ ok: false, why: expect.stringMatching(/^L4.*Pick one set/) });
    expect(s.rt.getSettings().live).toEqual(LIVE_LIMITS);
    s.rt.changeStrategy('default', undefined);
    expect(await s.goLive()).toEqual({ ok: true });
  });
  it('D57: changing the rules while LIVE is on stops new trades', async () => {
    const s = await live();
    await s.goLive();
    expect(s.rt.changeSetting('signal', { ...s.rt.getSettings().signal, adx_min: 10 }).errors).toEqual({});
    expect(s.rt.liveInfo().checks.filter((c) => !c.pass).map((c) => c.id)).toEqual(['L4']);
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
    for (const use of ['tuned', 'switch']) expect(s.rt.changeStrategy(use, undefined).errors).toHaveProperty('use');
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
  it('D57: LIVE limits only get stricter while LIVE is on, a LIVE trade is open, or LIVE has traded today', async () => {
    const s = await live();
    const raise = () => s.rt.changeSetting('live', { ...LIVE_LIMITS, max_daily_loss_pct: 50 }).errors;
    await s.goLive();
    for (const k of ['capital_rupees', 'risk_per_trade_pct', 'max_position_pct', 'max_daily_loss_pct', 'max_open_positions', 'max_trades_per_day', 'max_weekly_loss_pct', 'max_total_loss_pct'] as const) {
      const now = s.rt.getSettings();
      expect(s.rt.changeSetting('live', { ...LIVE_LIMITS, [k]: LIVE_LIMITS[k] + 1 }).errors).toEqual({ [k]: `Cannot be raised while LIVE is on. Enter ${LIVE_LIMITS[k]} or less` });
      expect(s.rt.getSettings()).toBe(now);
    }
    const lower = { ...LIVE_LIMITS, max_daily_loss_pct: 1 };
    expect(s.rt.changeSetting('live', lower).errors).toEqual({});
    expect(s.rt.changeSetting('live', LIVE_LIMITS).errors).toHaveProperty('max_daily_loss_pct');
    // PAPER limits stay free.
    expect(s.rt.changeSetting('paper', { ...s.rt.getSettings().paper, max_daily_loss_pct: 50 }).errors).toEqual({});
    await s.rt.switchMode('PAPER');
    expect(s.rt.changeSetting('live', LIVE_LIMITS).errors).toEqual({});
    s.db.savePosition(closedPosition(1, '2026-12-22', { mode: 'LIVE' }));
    expect(raise()).toEqual({ max_daily_loss_pct: expect.stringContaining('LIVE has traded today') });
    // Emptying a limit first would be a way around it.
    expect(s.rt.changeSetting('live', { ...LIVE_LIMITS, max_daily_loss_pct: null }).errors).toHaveProperty('max_daily_loss_pct');
    s.setTime('10:00', '2026-12-23');
    expect(raise()).toEqual({});
  });
  it('L3: LIVE limits saved before the weekly and total ones existed keep LIVE shut until those are entered', async () => {
    const s = await live();
    const { max_weekly_loss_pct: _w, max_total_loss_pct: _t, ...old } = LIVE_LIMITS;
    s.db.setKv('settings', { ...s.rt.getSettings(), live: old });
    expect(loadSettings(s.db, s.rt.strategy).live).toEqual({ ...old, max_weekly_loss_pct: null, max_total_loss_pct: null });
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
    expect(having(/\bfetch\(|new WebSocket\(|node:https?['"]/)).toEqual(['brokers/kite/http.ts', 'brokers/kite/ticker.ts', 'scripts/telegram-setup.ts', 'server/alerts.ts', 'server/filings.ts', 'server/runtime.ts']);
    // O19 and O21: the three later ones know no Kite address, token or key.
    for (const f of ['scripts/telegram-setup.ts', 'server/alerts.ts', 'server/filings.ts']) expect(readFileSync(f, 'utf8')).not.toMatch(/kite\.trade|KITE_|accessToken|from .[^']*brokers/);
  });
  it('the repo ships with live trading off', () => {
    expect(readFileSync('.env.example', 'utf8')).toMatch(/^LIVE_TRADING_ENABLED=$/m);
    expect(having(/LIVE_TRADING_ENABLED'\] === 'true'/)).toEqual(['server/env.ts']);
  });

  const door = async (over: Partial<LiveGateInput> = {}, open: Position[] = []) => {
    const k = await mockKite();
    closers.push(k.close);
    k.accessTokens.add('good');
    return { k, broker: openLiveBroker({ http: new KiteHttp({ root: k.env.KITE_API_ROOT, apiKey: k.apiKey, now: Date.now, steady: () => performance.now() }), accessToken: () => 'good', onRefused: () => undefined, checks: () => liveChecks({ ...GOOD, ...over }), stocksOnly: () => !paperProven(over.paper ?? GOOD.paper), open: () => open }) };
  };
  const buy: OrderRequest = { tag: 'TPabc', instrument: STOCK, side: 'BUY', qty: 5, type: 'LIMIT', product: 'MIS', validity: 'DAY', limitPaise: 150000 };
  it('with any one item missing, an opening order never leaves the server', async () => {
    const holes: Record<LiveCheckId, Partial<LiveGateInput>> = {
      L1: { enabled: false }, L2: { charges: { missing: ['x'], verifiedOn: null } }, L3: { limits: { ...LIVE_LIMITS, capital_rupees: null } }, L4: { paper: { sessions: 0, trades: 0, net: 0, others: 0, seen: false, switching: false, testing: false } },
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
  it('D93: without the PAPER result a stock order leaves, an option order never does, and an open option can still be closed', async () => {
    const over = { paper: UNPROVEN, limits: { ...LIVE_LIMITS, capital_rupees: 50_000 } };
    const ce: Instrument = { ...STOCK, id: 'NFO:NIFTY26D2924000CE', symbol: 'NIFTY26D2924000CE', exchange: 'NFO', kind: 'OPTION', lotSize: 65 };
    const { k, broker } = await door(over);
    await expect(broker.placeOrder({ ...buy, instrument: ce, qty: 65 })).rejects.toThrow('stocks only');
    expect(k.requests).toEqual([]);
    await expect(broker.placeOrder(buy)).resolves.toMatchObject({ orderId: expect.any(String) });
    const held = await door(over, [{ ...closedPosition(1, '2026-12-22', { mode: 'LIVE' }), instrument: ce, state: 'OPEN', filledQty: 65, exitedQty: 0 }]);
    await held.broker.placeOrder({ ...buy, instrument: ce, side: 'SELL', qty: 65 });
    expect(held.k.orderCalls()).toEqual(['POST']);
    // With the PAPER result, options may be bought as before.
    const proven = await door();
    await proven.broker.placeOrder({ ...buy, instrument: ce, qty: 65 });
    expect(proven.k.orderCalls()).toEqual(['POST']);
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
