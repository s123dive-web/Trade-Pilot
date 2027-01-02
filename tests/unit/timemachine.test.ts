// O22: the time machine. All prices are made-up.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DAY, fromIst, MINUTE } from '../../core/time.ts';
import { evenShare, fiveMinuteBars, HEADS, LAST, poolOf, replay, replayText, slotOf, verdict, type DayBars } from '../../core/timemachine.ts';
import type { Candle } from '../../core/types.ts';
import type { AppState, JournalPage } from '../../server/api-types.ts';
import { closedPosition } from '../fixtures/live.ts';
import { fixtureRates, key3, sampleCandles, timeMachineBars } from '../fixtures/load.ts';
import { paperServer, STOCK_TOKEN } from '../fixtures/paper.ts';

const closers: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of closers.splice(0).reverse()) await c();
});
const bars: DayBars[] = timeMachineBars();

describe('O22 items 4 to 8', () => {
  it.each(key3.timemachine.cases)('$id', (c) => {
    const pool = poolOf(bars, c.trade_day);
    expect(pool.days).toBe(c.expect.full_days);
    const got = replay({ direction: c.side, entry: c.entry_paise, stop: c.stop_paise, target: c.target_paise, slot: c.entry_slot }, pool, key3.timemachine.replays, key3.timemachine.seed);
    if (!c.expect.figure) return void expect(got).toMatchObject({ ok: false, days: c.expect.full_days, why: c.id.startsWith('TM4') ? c.expect.why : `it needs 20 full days of prices, and has ${c.expect.full_days}` });
    if (!got.ok) throw new Error(got.why);
    const { r } = got;
    expect([r.target, r.stop, r.neither, r.green, r.barsLeft, r.rAtTarget]).toEqual([c.expect.target, c.expect.stop, c.expect.neither, c.expect.green, c.expect.bars_left, c.expect.r_at_target]);
    for (const [a, b] of [[r.median, c.expect.median_close_paise], [r.p5, c.expect.p5_close_paise], [r.p95, c.expect.p95_close_paise]] as const) expect(Math.abs(a - b)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(r.avgR - c.expect.avg_R)).toBeLessThanOrEqual(0.0005);
  });
  it.each(key3.verdict_cases)('verdict $id', ({ expect: want, break_even_share, ...n }) => {
    const v = verdict(n, break_even_share);
    expect([v.head, v.neitherNote]).toEqual([want.head, want.neither_note]);
    if (want.share_of_decided === null) expect(v.share).toBeNull();
    else expect(Math.abs(v.share! - want.share_of_decided)).toBeLessThanOrEqual(0.0005);
  });
  it('builds a bar from its minutes, and a slot without one is missing', () => {
    const m = (at: string, open: number, high: number, low: number, close: number): Candle => ({ ts: fromIst('2026-12-22', at), open, high, low, close, volume: 1 });
    const got = fiveMinuteBars([m('09:15', 10, 12, 9, 11), m('09:19', 11, 15, 8, 14), m('15:09', 1, 2, 1, 2), m('15:10', 99, 99, 99, 99)]);
    expect([got[0], got[1], got[LAST], got.length]).toEqual([[10, 15, 8, 14], null, [1, 2, 1, 2], 71]);
  });
  it('the slot holds the minute of the fill', () => {
    expect(['09:14', '09:15', '09:19', '09:20', '15:05', '15:09', '15:10'].map((t) => slotOf(fromIst('2026-12-22', t)))).toEqual([null, 0, 0, 1, 70, 70, null]);
  });
  it('the share that covers the charges: a SHORT is the mirror, and a tiny trade has none', () => {
    const [long, short] = [{ direction: 'LONG', entry: 100_000, stop: 99_000, target: 102_000 }, { direction: 'SHORT', entry: 100_000, stop: 101_000, target: 98_000 }] as const;
    for (const t of [long, short]) {
      const even = evenShare({ ...t, qty: 100 }, fixtureRates)!;
      expect(even).toBeGreaterThan(1 / 3);
      expect(even).toBeLessThan(0.5);
    }
    expect(evenShare({ direction: 'LONG', entry: 100_000, stop: 99_900, target: 100_010, qty: 1 }, fixtureRates)).toBeNull();
  });
  it('the words are those of the spec, and name no rupee (S8)', () => {
    const { head, text } = replayText('SAMPLE', 4, { days: 25, target: 1658, stop: 7336, neither: 1006 }, 0.34);
    expect(`Time machine: ${text} ${head}`).toBe("Time machine: SAMPLE's own last 25 days, replayed 10,000 times from 09:40 to 15:10 (seed 19). Target first 16.6%, stop-loss first 73.4%, neither 10.1%. Of the replays that reached one of them, the target came first in 18%. This trade needs 34% to cover losses and charges. Strongly toward the stop-loss.");
    expect(replayText('X', 69, { days: 25, target: 0, stop: 0, neither: 10_000 }, 0.5)).toMatchObject({ head: HEADS.NONE_DECIDED, text: expect.stringMatching(/neither 100\.0%\.$/) });
  });
});

/** The sample bars as one-minute prices on weekdays before this day. */
function pastMinutes(last: string): Candle[] {
  const out: Candle[] = [];
  let at = fromIst(last, '09:15');
  for (const d of bars.toReversed()) {
    while ([0, 6].includes(new Date(at).getUTCDay())) at -= DAY;
    d.bars.forEach((b, i) => {
      if (b) for (let n = 0; n < 5; n++) out.push({ ts: at + (i * 5 + n) * MINUTE, open: b[0], high: b[1], low: b[2], close: b[3], volume: 1 });
    });
    at -= DAY;
  }
  return out.sort((a, b) => a.ts - b.ts);
}

async function setUp(at: string) {
  const dir = mkdtempSync(join(tmpdir(), 'tp-tm-'));
  closers.push(() => rmSync(dir, { recursive: true, force: true }));
  const p = await paperServer({ at, historyPath: join(dir, 'history.db'), timeMachinePath: join(dir, 'timemachine.db') });
  closers.push(p.close);
  p.kite.state.minutes.set(STOCK_TOKEN, pastMinutes('2026-12-21'));
  await p.rt.switchMode('PAPER');
  const cookie = await p.login();
  const json = async <T>(url: string) => (await p.app.inject({ url, headers: { cookie } })).json<T>();
  const minuteRequests = () => p.kite.requests.filter((r) => r.path.includes(`/${STOCK_TOKEN}/minute`)).length;
  const replayIs = async (id: string, state: string) => {
    await vi.waitFor(() => {
      p.rt.second();
      expect(p.rt.replaysOf('PAPER', [id])[id]).toMatchObject({ state });
    }, { timeout: 30_000, interval: 100 });
    return p.rt.replaysOf('PAPER', [id])[id]!;
  };
  return { ...p, json, minuteRequests, replayIs };
}
const trade = (id: string, at: string, over: object = {}) => {
  const ts = fromIst('2026-12-22', at);
  const entry = sampleCandles()[0]!.open;
  return { ...closedPosition(1, '2026-12-22', { id }), underlying: 'MADEUP', createdAt: ts, openedAt: ts, closedAt: ts + 600_000, direction: 'LONG' as const, side: 'BUY' as const, entryPaise: entry, stopPaise: Math.round(entry * 0.99), targetPaise: Math.round(entry * 1.02), filledQty: 10, ...over };
};

describe('O22 in the server', () => {
  it('saves the prices after the close, replays the trade in its own thread and changes nothing on it (S13)', async () => {
    const p = await setUp('16:00');
    const a = trade('t1', '10:02');
    p.db.savePosition(a);
    p.db.addJournal({ ts: a.openedAt, mode: 'PAPER', day: a.day, kind: 'TAKEN', underlying: 'MADEUP', symbol: 'MADEUP', positionId: 't1', reason: 'x' } as never);
    const before = JSON.stringify([p.db.positions('PAPER'), p.rt.getSettings()]);
    // Before there are prices it says what is missing.
    expect(await p.replayIs('t1', 'FAILED')).toEqual({ state: 'FAILED', text: 'Could not be simulated: it needs 20 full days of prices, and has 0.' });
    await p.zerodhaLogin();
    const done = await p.replayIs('t1', 'DONE');
    expect(done).toMatchObject({ text: expect.stringMatching(/^MADEUP's own last \d\d days, replayed 10,000 times from 10:05 to 15:10 \(seed 19\)\./), after: expect.stringContaining('Not a forecast') });
    expect((await p.json<JournalPage>('/api/journal')).replays['t1']).toEqual(done);
    expect(JSON.stringify([p.db.positions('PAPER'), p.rt.getSettings()])).toBe(before);
    expect(p.kite.writes()).toEqual([]);
    // Once for each close.
    const asked = p.minuteRequests();
    for (let n = 0; n < 5; n++) p.rt.second();
    await new Promise((r) => setTimeout(r, 200));
    expect(p.minuteRequests()).toBe(asked);
  }, 60_000);
  it('N11.10: asks for no past minutes on a weekday from 09:00 to 15:45', async () => {
    const p = await setUp('12:00');
    await p.zerodhaLogin();
    for (const at of ['09:00', '12:00', '15:44']) {
      p.setTime(at);
      p.rt.second();
      await new Promise((r) => setTimeout(r, 100));
    }
    expect(p.minuteRequests()).toBe(0);
  });
  it('options and trades without a target are not simulated, and REPLAY says nothing', async () => {
    const p = await setUp('12:00');
    const noTarget = trade('t2', '10:02', { targetPaise: null });
    const option = { ...trade('t3', '10:02'), instrument: { ...noTarget.instrument, kind: 'OPTION' as const } };
    p.db.savePosition(noTarget);
    p.db.savePosition(option);
    const text = 'Not simulated: only stock trades with a target are.';
    expect(p.rt.replaysOf('PAPER', ['t2', 't3'])).toEqual({ t2: { state: 'NOT', text }, t3: { state: 'NOT', text } });
    p.db.savePosition(trade('t4', '15:12'));
    expect(await p.replayIs('t4', 'FAILED')).toMatchObject({ text: 'Could not be simulated: it was filled outside 09:15 to 15:10.' });
    expect((await p.json<AppState>('/api/state')).mode).toBe('PAPER');
    expect(p.rt.replaysOf('REPLAY', ['t2'])).toEqual({});
  });
});
