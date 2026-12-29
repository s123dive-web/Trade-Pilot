// O16 in the real server, on a mock Kite server and a hand-set clock. All prices are made-up.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { MINUTE } from '../../core/time.ts';
import type { Candle } from '../../core/types.ts';
import type { HistoryLongPage, HistoryPage } from '../../server/api-types.ts';
import { HistoryStore } from '../../server/history-store.ts';
import { sampleCandles } from '../fixtures/load.ts';
import { NIFTY_TOKEN, niftyCandles, paperServer, STOCK_TOKEN } from '../fixtures/paper.ts';

const closers: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of closers.splice(0).reverse()) await c();
});
const minutes = (list: Candle[]) => list.flatMap((c) => Array.from({ length: 15 }, (_, n) => ({ ...c, ts: c.ts + n * MINUTE, high: c.open, low: c.open, close: c.open })));

async function setUp(at: string, day = '2026-12-23') {
  const dir = mkdtempSync(join(tmpdir(), 'tp-history-'));
  closers.push(() => rmSync(dir, { recursive: true, force: true }));
  const p = await paperServer({ at, day, watch: { indices: ['NIFTY'], stocks: ['MADEUP'] }, historyPath: join(dir, 'history.db') });
  closers.push(p.close);
  p.kite.state.minutes.set(STOCK_TOKEN, minutes(sampleCandles()));
  p.kite.state.minutes.set(NIFTY_TOKEN, minutes(niftyCandles()));
  const cookie = await p.login();
  const page = async () => (await p.app.inject({ url: '/api/history', headers: { cookie } })).json<HistoryPage>();
  const run = () => p.app.inject({ method: 'POST', url: '/api/history/run', headers: { cookie, origin: 'http://localhost', host: 'localhost' } });
  const done = async () => {
    for (let n = 0; n < 300; n += 1) {
      const got = await page();
      if (got.state === 'IDLE') return got;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error('it did not finish');
  };
  return { ...p, page, run, done, path: join(dir, 'history.db') };
}

describe('O16 in the server', () => {
  it('needs a login of the owner', async () => {
    const p = await setUp('16:00');
    expect((await p.app.inject({ url: '/api/history' })).statusCode).toBe(401);
    expect((await p.app.inject({ method: 'POST', url: '/api/history/run', headers: { origin: 'http://localhost', host: 'localhost' } })).statusCode).toBe(401);
  });
  it('without saved prices and without Zerodha it says what to do', async () => {
    const p = await setUp('16:00');
    const r = await p.run();
    expect(r.statusCode).toBe(409);
    expect(r.json()).toMatchObject({ why: expect.stringContaining('Log in to Zerodha') });
    expect(await p.page()).toMatchObject({ state: 'IDLE', result: null, loggedIn: false });
  });
  it('after the close it saves and plays by itself, and leaves the PAPER records and settings alone (S11)', async () => {
    const p = await setUp('16:00');
    const records = () => JSON.stringify([p.db.positions('PAPER'), p.db.positions('LIVE'), p.db.journal({ mode: 'PAPER' }), p.rt.getSettings(), p.rt.results().paper, p.rt.liveInfo().checks]);
    await p.zerodhaLogin();
    const before = records();
    p.rt.second();
    const got = await p.done();
    expect(got.problem).toBeNull();
    const r = got.result!;
    expect(r.days).toEqual(['2026-12-21', '2026-12-22', '2026-12-23']);
    expect(r.runs.map((x) => x.id)).toEqual(['default', 'tuned', 'both']);
    expect(r.runs[0]!.trades).toBeGreaterThan(0);
    for (const x of r.runs) {
      expect(x.days.reduce((n, d) => n + d.net, 0)).toBe(x.net);
      expect(x.list).toHaveLength(x.trades);
      expect(x.gross - x.charges).toBe(x.net);
    }
    // The expiries of these days are not in the mock's list or in the file, so the NIFTY signals have no option price and no trade.
    expect(r.runs.flatMap((x) => x.list).some((t) => t.kind === 'OPTION')).toBe(false);
    expect(got.changed).toBe(false);
    expect(got.real).toEqual([]);
    expect(records()).toBe(before);
    // Nothing is ordered, and nothing is asked for twice for the same close.
    expect(p.kite.writes()).toEqual([]);
    const asked = p.kite.requests.length;
    p.rt.second();
    expect((await p.page()).state).toBe('IDLE');
    expect(p.kite.requests.slice(asked).filter((q) => q.path.includes('/minute'))).toEqual([]);

    // Prices that are saved but were never played, as after scripts/save-history.ts: it plays them by itself.
    const store = new HistoryStore(p.path);
    store.setKv('result', null);
    store.close();
    p.rt.second();
    expect((await p.done()).result?.runs).toHaveLength(3);
    expect(p.kite.requests.slice(asked).filter((q) => q.path.includes('/minute'))).toEqual([]);

    // A changed setting is pointed out, and a new run uses it.
    p.rt.changeSetting('profitCheck', { enabled: false });
    expect((await p.page()).changed).toBe(true);
    expect((await p.run()).statusCode).toBe(200);
    expect(await p.done()).toMatchObject({ changed: false, result: { used: { profitCheck: false } } });
  }, 60_000);
  it('shows a longer run from its file, with every total and the newest 200 trades, and never a broken file', async () => {
    const p = await setUp('16:00');
    const cookie = await p.login();
    const long = async () => (await p.app.inject({ url: '/api/history/long', headers: { cookie } })).json<HistoryLongPage>();
    expect((await p.app.inject({ url: '/api/history/long' })).statusCode).toBe(401);
    expect(await long()).toEqual({ result: null, changed: false, problem: null });
    await p.zerodhaLogin();
    await p.run();
    const made = (await p.done()).result!;
    const trade = { openedAt: 1, closedAt: 2, symbol: 'MADEUP', underlying: 'MADEUP', kind: 'STOCK' as const, side: 'BUY' as const, set: 'default' as const, qty: 1, entry: 100, exit: 101, net: 1, reason: 'STOP', note: null };
    const big = { ...made, runs: made.runs.map((x) => ({ ...x, trades: 250, list: Array.from({ length: 250 }, (_, n) => ({ ...trade, net: n })) })) };
    const file = join(p.path, '..', 'history-180', 'result.json');
    mkdirSync(join(file, '..'));
    writeFileSync(file, JSON.stringify(big));
    const got = await long();
    expect(got).toMatchObject({ changed: false, problem: null });
    expect(got.result!.runs.map((x) => [x.trades, x.list.length, x.list.at(-1)!.net])).toEqual(big.runs.map(() => [250, 200, 249]));
    // The ten days stay what they were.
    expect((await p.page()).result).toEqual(made);
    for (const bad of ['{', 'null', JSON.stringify({ ...big, runs: [{ id: 'default' }] }), JSON.stringify({ ...big, days: ['<b>'] })]) {
      writeFileSync(file, bad);
      expect(await long()).toMatchObject({ result: null, problem: expect.stringContaining('could not be read') });
    }
  });
  it('while the market is open it only waits, and it starts after 15:45', async () => {
    const p = await setUp('11:00');
    await p.zerodhaLogin();
    p.rt.second();
    expect((await p.page()).state).toBe('IDLE');
    expect((await p.run()).statusCode).toBe(200);
    p.rt.second();
    expect((await p.page()).state).toBe('WAITING');
    expect(p.kite.requests.some((q) => q.path.endsWith('/minute'))).toBe(false);
    p.setTime('15:46');
    p.rt.second();
    const got = await p.done();
    expect(got.result?.days).toEqual(['2026-12-21', '2026-12-22', '2026-12-23']);
  }, 60_000);
  it('a fault at Zerodha is shown with what happens next, and is not repeated every second', async () => {
    const p = await setUp('16:00');
    await p.zerodhaLogin();
    p.kite.state.lists = {};
    p.rt.second();
    expect(await p.done()).toMatchObject({ result: null, problem: expect.stringContaining('tries again in 10 minutes') });
    p.rt.second();
    expect((await p.page()).state).toBe('IDLE');
  }, 60_000);
});
