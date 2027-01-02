// O20: the after-close scan. All stocks and prices are made-up.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DayBreakRules } from '../../core/day-break.ts';
import { checkScanConfig, isLiquid, mostTraded, movedTag, movingPct, scanCloses } from '../../core/scan.ts';
import { DAY, fromIst } from '../../core/time.ts';
import type { Candle } from '../../core/types.ts';
import type { ScanPage } from '../../server/api-types.ts';
import { loadNamed, loadScanConfig } from '../../server/config.ts';
import { stocksWithFutures } from '../../brokers/kite/instruments.ts';
import { key3 } from '../fixtures/load.ts';
import { paperServer } from '../fixtures/paper.ts';

const closers: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of closers.splice(0).reverse()) await c();
});
/** One candle a day, ending on `last`, weekends left out. */
const daily = (closes: number[], last: string, volume = 1_000_000): Candle[] => {
  const out: Candle[] = [];
  for (let ts = fromIst(last, '00:00'), i = closes.length - 1; i >= 0; ts -= DAY) {
    if ([0, 6].includes(new Date(ts + 330 * 60_000).getUTCDay())) continue;
    const c = closes[i--]!;
    out.unshift({ ts, open: c, high: c, low: c, close: c, volume });
  }
  return out;
};

describe('O20 items 2, 4 and 5: the rules', () => {
  it.each(key3.scan_cases)('$id gives the figures of the answer key', ({ closes_paise, expect: want }) => {
    const r = scanCloses(closes_paise);
    if (!want.scanned || !r.scanned) return void expect(r).toEqual(want);
    expect([...r.tags].sort()).toEqual([...want.tags].sort());
    expect(r.high20).toBe(want.high20_paise);
    for (const [got, exact] of [[r.rsi, want.rsi], [r.rsiPrev, want.rsi_prev], [r.ma20, want.ma20_paise], [r.runPct, want.run_pct], [r.range5Pct, want.range5_pct]] as const) expect(Math.abs(got - exact)).toBeLessThanOrEqual(0.0001);
  });
  it('leaves illiquid stocks out and puts the most rupees traded first', () => {
    const { rows, expect: want, ...cfg } = key3.liquidity_case;
    const all = rows.map((r) => ({ symbol: r.symbol, close: r.close_paise, volume: r.volume }));
    const ok = (r: (typeof all)[number]) => isLiquid(r, { ...cfg, moving_pct: 3, days_back: 100 });
    expect(all.filter((r) => !ok(r)).map((r) => r.symbol)).toEqual(want.illiquid);
    expect(all.filter(ok).sort(mostTraded).map((r) => r.symbol)).toEqual(want.order_most_traded_first);
  });
  it('the 5-day tags use the rule and the 3% of Shraddha 3', () => {
    const rules = loadNamed().map((n) => n.rules).find((r): r is DayBreakRules => r.kind === 'day-break')!;
    expect(rules.momentum_pct).toBe(3);
    const of = (...closes: number[]) => movedTag(daily(closes, '2026-12-22'), rules);
    expect([of(9000, 10000, 10000, 10000, 10000, 10300), of(9000, 10000, 10000, 10000, 10000, 10299), of(11000, 10000, 10000, 10000, 10000, 9700), of(10000, 10300)]).toEqual(['moved_5d_up', null, 'moved_5d_down', null]);
  });
  it('a file with a wrong or missing value is not used', () => {
    const good = loadScanConfig()!;
    expect(good).toEqual({ min_price_rupees: 50, min_volume: 500_000, moving_pct: 3, days_back: 100 });
    for (const bad of [null, {}, { ...good, moving_pct: '3' }, { ...good, days_back: 20 }, { ...good, min_volume: -1 }]) expect(checkScanConfig(bad)).toBeNull();
  });
  it('O21: a stock is moving from exactly 3% on', () => {
    expect([movingPct(10300, 10000, 3), movingPct(10299, 10000, 3), movingPct(9700, 10000, 3)]).toEqual([3, null, -3]);
  });
});

const row = (token: number, symbol: string) => `${token},1,${symbol},"${symbol} LTD",0,,0,0.05,1,EQ,NSE,NSE`;
const future = (token: number, name: string) => `${token},1,${name}26DECFUT,"${name}",0,2026-12-29,0,0.05,500,FUT,NFO-FUT,NFO`;
const closesOf = (id: string) => key3.scan_cases.find((c) => c.id.startsWith(id))!.closes_paise;

async function setUp(at: string, day = '2026-12-22') {
  const dir = mkdtempSync(join(tmpdir(), 'tp-scan-'));
  closers.push(() => rmSync(dir, { recursive: true, force: true }));
  const p = await paperServer({ at, day, historyPath: join(dir, 'history.db') });
  closers.push(p.close);
  const s = p.kite.state;
  s.lists['NSE']!.push(...['BREAK', 'FLAG', 'NONE', 'THIN', 'NEWONE', 'NOFUT'].map((n, i) => row(2001 + i, n)));
  s.lists['NFO']!.push(...['BREAK', 'FLAG', 'NONE', 'THIN', 'NEWONE', 'NIFTY'].map((n, i) => future(3001 + i, n)));
  s.days.set(2001, daily(closesOf('SC1'), '2026-12-22'));
  s.days.set(2002, daily(closesOf('SC2'), '2026-12-22', 5_000_000));
  s.days.set(2003, daily(closesOf('SC6'), '2026-12-22'));
  s.days.set(2004, daily(closesOf('SC1'), '2026-12-22', 10));
  s.days.set(2005, daily(closesOf('SC7'), '2026-12-22'));
  const cookie = await p.login();
  const page = async () => (await p.app.inject({ url: '/api/scan', headers: { cookie } })).json<ScanPage>();
  const again = () => p.app.inject({ method: 'POST', url: '/api/scan/run', headers: { cookie } });
  const dayRequests = () => p.kite.requests.filter((r) => r.path.endsWith('/day')).length;
  /** Seconds pass until it is over. */
  const done = () => vi.waitFor(async () => {
    p.rt.second();
    const got = await page();
    expect(got.state).toBe('IDLE');
    expect(got.result ?? got.problem).not.toBeNull();
    return got;
  }, { timeout: 25_000, interval: 100 });
  return { ...p, page, again, done, dayRequests };
}

describe('O20 in the server', () => {
  it('finds the stocks with futures by the name of the contract', () => {
    const head = 'instrument_token,exchange_token,tradingsymbol,name,last_price,expiry,strike,tick_size,lot_size,instrument_type,segment,exchange';
    expect(stocksWithFutures([head, row(1, 'B'), row(2, 'A'), row(3, 'C')].join('\n'), [head, future(9, 'A'), future(8, 'B'), future(7, 'NIFTY')].join('\n'))).toEqual([{ symbol: 'A', token: 2 }, { symbol: 'B', token: 1 }]);
  });
  it('after the close it scans by itself, says what it did, and orders and changes nothing (S13)', async () => {
    const p = await setUp('16:00');
    await p.zerodhaLogin();
    const before = JSON.stringify([p.rt.getSettings(), p.db.positions('PAPER'), p.db.journal({ mode: 'PAPER' })]);
    const got = await p.done();
    expect(got.problem).toBeNull();
    expect(got.result).toMatchObject({ upTo: '2026-12-22', asked: 5, read: 5, illiquid: 1, short: 1, scanned: 3 });
    expect(got.result!.rows.map((r) => [r.symbol, r.tags.filter((t) => !t.startsWith('moved'))])).toEqual([['FLAG', ['bull_flag']], ['BREAK', ['breakout_20d']]]);
    expect(got.old).toBe(false);
    expect(p.kite.writes()).toEqual([]);
    expect(JSON.stringify([p.rt.getSettings(), p.db.positions('PAPER'), p.db.journal({ mode: 'PAPER' })])).toBe(before);
    // Once for each close.
    const asked = p.dayRequests();
    expect(asked).toBe(5);
    p.rt.second();
    expect(p.dayRequests()).toBe(asked);
    // The next evening the list is old until the new one is there.
    p.setTime('15:50', '2026-12-23');
    expect((await p.page()).old).toBe(true);
  }, 40_000);
  it('N11.10: asks Kite nothing on a weekday from 09:00 to 15:45, also when the owner presses the button', async () => {
    const p = await setUp('09:00');
    await p.zerodhaLogin();
    for (const at of ['09:00', '12:00', '15:44']) {
      p.setTime(at);
      expect((await p.again()).statusCode).toBe(200);
      p.rt.second();
      expect(await p.page()).toMatchObject({ state: 'WAITING', marketOpen: true });
    }
    expect(p.dayRequests()).toBe(0);
    p.setTime('15:46');
    await p.done();
    expect(p.dayRequests()).toBe(5);
  }, 40_000);
  it('before 15:45 the candle of today does not count, and a stock that fails is counted as one', async () => {
    const p = await setUp('08:00');
    p.kite.state.days.delete(2003);
    await p.zerodhaLogin();
    const got = await p.done();
    expect(got.result).toMatchObject({ upTo: '2026-12-21', asked: 5, read: 4 });
  }, 40_000);
  it('without a login it says so, and with no stock to read the last list stays', async () => {
    const p = await setUp('16:00');
    const r = await p.again();
    expect(r.statusCode).toBe(409);
    expect(r.json().why).toContain('Log in to Zerodha');
    expect((await p.app.inject({ url: '/api/scan' })).statusCode).toBe(401);
    p.db.setKv('scan', { ranAt: 1, upTo: '2026-12-01', asked: 1, read: 1, illiquid: 0, short: 0, scanned: 1, rows: [] });
    p.kite.state.days.clear();
    await p.zerodhaLogin();
    await vi.waitFor(async () => {
      p.rt.second();
      expect((await p.page()).problem).toContain('No stock could be read');
    }, { timeout: 20_000, interval: 100 });
    expect((await p.page()).result!.upTo).toBe('2026-12-01');
  }, 40_000);
});
