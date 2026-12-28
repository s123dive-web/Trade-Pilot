// G3, D10 and D57: weekly and total loss limits in LIVE, and trade size after losses. On the mock Kite. All prices are made-up.
import { describe, expect, it, vi } from 'vitest';
import { weekStart } from '../../core/time.ts';
import type { Position } from '../../engine/types.ts';
import { Db } from '../../server/db.ts';
import { candlesToSignal, paperRig, replayRig, STOCK, STOCK_WATCH } from '../fixtures/harness.ts';
import { closedPosition, LIVE_LIMITS, paperHistory } from '../fixtures/live.ts';
import { closers, codes, conditions, inTrade, orders, signal, start, WAIT } from '../fixtures/live-steps.ts';
import { paperServer } from '../fixtures/paper.ts';

/** Tuesday 22 Dec 2026 is the day of these tests, so its week starts on the 21st. */
const lost = (rupees: number, day: string, over: Partial<Position> = {}) => closedPosition(1, day, { mode: 'LIVE', gross: 0, charges: 0, net: -rupees * 100, ...over });
const withLoss = (rupees: number, day: string): Db => {
  const db = new Db(':memory:');
  paperHistory(db);
  db.savePosition(lost(rupees, day));
  return db;
};

describe('D57 weekly and total loss limits', () => {
  it('a week starts on Monday', () => {
    expect(['2026-12-21', '2026-12-22', '2026-12-27', '2026-12-28', '2027-01-01'].map(weekStart)).toEqual(['2026-12-21', '2026-12-21', '2026-12-21', '2026-12-28', '2026-12-28']);
  });
  it('a week at its limit opens no trade, and says so; a week earlier does not count', async () => {
    const s = await start({ db: withLoss(16_000, '2026-12-21') });
    expect(conditions(s)).toContain('WEEK_LOSS');
    await signal(s);
    await vi.waitFor(() => expect(codes(s)).toEqual(['G3', 'G3']), WAIT);
    expect(s.db.journal({ mode: 'LIVE' })[0]).toMatchObject({ kind: 'SKIPPED', reason: expect.stringContaining('the weekly loss limit of 8% was reached, so no new trades until next week') });
    expect(s.kite.state.orders).toEqual([]);

    const earlier = await inTrade({ db: withLoss(16_000, '2026-12-18') });
    expect(conditions(earlier)).not.toContain('WEEK_LOSS');
  }, 20_000);
  it('an open loss that takes the week past its limit closes the trade before the stop-loss, and a better price does not lift it', async () => {
    // ₹300 of room: more than the charges of about ₹155, so only the fall in price can use it up.
    const s = await inTrade({ db: withLoss(15_700, '2026-12-21') });
    const p = () => s.db.positions('LIVE').at(-1)!;
    expect(p()).toMatchObject({ state: 'OPEN', exitReason: null });
    s.live.price = p().stopPaise + 200;
    await vi.waitFor(() => expect(p()).toMatchObject({ state: 'CLOSED', exitReason: 'LOSS_LIMIT' }), WAIT);
    expect(orders(s).filter((o) => o.includes('SL'))).toEqual(['SL SELL 32 CANCELLED']);
    expect(conditions(s)).toContain('WEEK_LOSS');
    s.db.savePosition(lost(0, '2026-12-21'));
    expect(conditions(s)).toContain('WEEK_LOSS');
  }, 20_000);
  it('the total limit stays on until the owner allows a larger loss, which is not possible on the same day', async () => {
    const s = await start({ db: withLoss(29_800, '2026-11-02') });
    await signal(s);
    await vi.waitFor(() => expect(s.db.livePositions('LIVE')[0]).toMatchObject({ state: 'OPEN' }), WAIT);
    s.live.price = s.db.livePositions('LIVE')[0]!.stopPaise + 200;
    await vi.waitFor(() => expect(s.db.positions('LIVE').at(-1)).toMatchObject({ state: 'CLOSED', exitReason: 'LOSS_LIMIT' }), WAIT);
    expect(conditions(s)).toContain('TOTAL_LOSS');
    await s.rt.switchMode('PAPER');
    const larger = { ...LIVE_LIMITS, max_total_loss_pct: 20 };
    expect(s.rt.changeSetting('live', larger).errors).toHaveProperty('max_total_loss_pct');
    s.setTime('08:00', '2026-12-23');
    await s.zerodhaLogin();
    await s.rt.checkIp();
    expect(await s.goLive()).toEqual({ ok: true });
    expect(conditions(s)).toContain('TOTAL_LOSS');
    await s.rt.switchMode('PAPER');
    expect(s.rt.changeSetting('live', larger).errors).toEqual({});
    expect(await s.goLive()).toEqual({ ok: true });
    expect(conditions(s)).not.toContain('TOTAL_LOSS');
  }, 20_000);
  it('PAPER has no weekly or total limit', async () => {
    const rig = paperRig({ limits: { max_weekly_loss_pct: 1, max_total_loss_pct: 1 } });
    rig.db.savePosition(closedPosition(1, '2026-12-21', { net: -1_000_000 }));
    await rig.tick(STOCK.id, 152400, 5);
    await rig.engine.onCandles(STOCK_WATCH, candlesToSignal(0));
    expect(rig.db.livePositions('PAPER')).toHaveLength(1);
  });
});

describe('D10 size after losses', () => {
  const qtyAfter = async (net: number, before: (db: Db) => void = () => undefined) => {
    const rig = paperRig();
    rig.db.savePosition(closedPosition(1, '2026-12-21', { net }));
    before(rig.db);
    await rig.tick(STOCK.id, 152400, 5);
    await rig.engine.onCandles(STOCK_WATCH, candlesToSignal(0));
    return rig.db.livePositions('PAPER')[0]?.plannedQty ?? 0;
  };
  it('a loss makes the next trade smaller, a profit never makes it larger', async () => {
    // 25% of ₹2,00,000 is 32 shares at ₹1,524, and 25% of ₹1,50,000 is 24.
    expect(await qtyAfter(0)).toBe(32);
    expect(await qtyAfter(-5_000_000)).toBe(24);
    expect(await qtyAfter(5_000_000)).toBe(32);
    expect(await qtyAfter(-30_000_000)).toBe(0);
  });
  it('a new capital value counts results from then on', async () => {
    expect(await qtyAfter(-5_000_000, (db) => db.setKv('capital-since:PAPER', closedPosition(1, '2026-12-22').createdAt))).toBe(32);
    const s = await paperServer({ at: '10:00' });
    closers.push(s.close);
    const { paper } = s.rt.getSettings();
    s.rt.changeSetting('paper', { ...paper, max_open_positions: 3 });
    expect(s.db.getKv('capital-since:PAPER')).toBeNull();
    s.rt.changeSetting('paper', { ...paper, capital_rupees: 150_000 });
    expect(s.db.getKv('capital-since:PAPER')).toBeGreaterThan(0);
    expect(s.db.getKv('capital-since:LIVE')).toBeNull();
  });
  it('REPLAY keeps its fixed amount, so the sample days always give the same result (D11)', async () => {
    const rig = replayRig();
    rig.db.savePosition(closedPosition(1, '2026-12-01', { mode: 'REPLAY', net: -5_000_000 }));
    await rig.playAll();
    expect(rig.db.positions('REPLAY').find((p) => p.day === '2026-12-22')!.plannedQty).toBe(32);
  });
});
