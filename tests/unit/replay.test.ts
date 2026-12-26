import { describe, expect, it } from 'vitest';
import { istDateTime, istTime } from '../../core/time.ts';
import type { Candle } from '../../core/types.ts';
import { replayRig, openOrders } from '../fixtures/harness.ts';
import { sampleCandles } from '../fixtures/load.ts';

const trades = (db: ReturnType<typeof replayRig>['db']) =>
  db.positions('REPLAY').map((p) => ({ dir: p.direction, qty: p.filledQty, in: istDateTime(p.openedAt!), entry: p.entryPaise, out: istDateTime(p.closedAt!), exit: p.exitPaise, why: p.exitReason, net: p.net }));

describe('P2 end to end on the three sample days', () => {
  it('gives the three signals, each traded or skipped with a gate ID, and closes everything by 15:10', async () => {
    const rig = replayRig();
    await rig.playAll();
    expect(rig.errors).toEqual([]);
    const decisions = rig.db.journal({ mode: 'REPLAY' }).filter((r) => r.kind === 'TAKEN' || r.kind === 'SKIPPED').reverse();
    expect(decisions.map((r) => [istDateTime(r.ts), r.signal])).toEqual([
      ['2026-12-22 13:45', 'LONG'],
      ['2026-12-23 09:45', 'SHORT'],
      ['2026-12-23 13:30', 'SHORT'],
    ]);
    for (const r of decisions) if (r.kind === 'SKIPPED') expect(r.code).toMatch(/^G\d+$|^SIZE$/);
    expect(trades(rig.db)).toEqual([
      { dir: 'LONG', qty: 32, in: '2026-12-22 13:45', entry: 152407, out: '2026-12-22 15:10', exit: 151470, why: 'TIME', net: expect.any(Number) },
      { dir: 'SHORT', qty: 33, in: '2026-12-23 09:45', entry: 151211, out: '2026-12-23 11:00', exit: 148943, why: 'TARGET', net: expect.any(Number) },
      { dir: 'SHORT', qty: 33, in: '2026-12-23 13:30', entry: 148184, out: '2026-12-23 15:10', exit: 148757, why: 'TIME', net: expect.any(Number) },
    ]);
    for (const p of rig.db.positions('REPLAY')) {
      expect(istTime(p.closedAt!) <= '15:10').toBe(true);
      expect(p.net).toBe(p.gross! - p.charges!);
    }
    expect(rig.engine.live()).toEqual([]);
    expect(await rig.broker.positions()).toEqual([]);
    expect(await openOrders(rig.broker)).toEqual([]);
  });

  it('every journal row has a reason', async () => {
    const rig = replayRig();
    await rig.playAll();
    const rows = rig.db.journal({ mode: 'REPLAY' });
    expect(rows.length).toBeGreaterThanOrEqual(6);
    for (const r of rows) expect(r.reason.length).toBeGreaterThan(20);
  });

  it('restart recovery: restarting before every single candle changes nothing', async () => {
    const straight = replayRig();
    await straight.playAll();
    const db = replayRig().db;
    for (let index = 0; index < 75; index += 1) {
      const rig = replayRig({ db, index });
      await rig.engine.recover();
      for (const p of rig.engine.live()) {
        const stops = (await openOrders(rig.broker)).filter((o) => o.type === 'SL');
        expect(stops.map((o) => o.qty), `stop for ${p.id}`).toEqual([p.filledQty]);
      }
      await rig.driver.step();
      expect(rig.errors).toEqual([]);
    }
    expect(trades(db)).toEqual(trades(straight.db));
  });

  it('the kill switch closes the open position, and later signals are skipped at G1', async () => {
    const rig = replayRig();
    while (rig.engine.live().length === 0) await rig.driver.step();
    await rig.engine.setKill(true, 'test');
    expect(rig.engine.live()).toEqual([]);
    expect(rig.db.positions('REPLAY')[0]!.exitReason).toBe('KILL');
    expect(await openOrders(rig.broker)).toEqual([]);
    await rig.playAll();
    expect(rig.db.journal({ mode: 'REPLAY' }).filter((r) => r.kind === 'SKIPPED').map((r) => r.code)).toEqual(['G1', 'G1']);
    await rig.engine.setKill(false, 'test');
    expect(rig.engine.kill().on).toBe(false);
  });
});

describe('O6 ReplayBroker exits', () => {
  /** Replaces the candle after the LONG entry (22 Dec 13:45). Entry 1524.07, stop 1512.64, target 1546.93. */
  const withNext = (next: Partial<Candle>) => {
    const candles = sampleCandles();
    const i = candles.findIndex((c) => istDateTime(c.ts) === '2026-12-22 13:45');
    candles[i] = { ...candles[i]!, ...next };
    return replayRig({ candles: candles.slice(0, i + 1) });
  };
  it.each([
    ['stop', { low: 151000 }, 'STOP', 151264],
    ['target', { high: 155000 }, 'TARGET', 154693],
    ['both in one candle: the stop is taken', { low: 151000, high: 155000 }, 'STOP', 151264],
    ['open beyond the stop: filled at the open', { open: 150500, low: 150000 }, 'STOP', 150500],
  ])('%s', async (_name, next, why, exit) => {
    const rig = withNext(next);
    await rig.playAll();
    expect(rig.db.positions('REPLAY')[0]).toMatchObject({ state: 'CLOSED', exitReason: why, exitPaise: exit });
    expect(await openOrders(rig.broker)).toEqual([]);
  });

  it('G3: a breach closes everything and blocks the rest of that day only', async () => {
    const rig = replayRig({ limits: { max_daily_loss_pct: 0.05 } });
    await rig.playAll();
    const rows = rig.db.journal({ mode: 'REPLAY' });
    expect(rig.db.positions('REPLAY')[0]!.exitReason).toBe('DAILY_LOSS');
    expect(rows.some((r) => r.kind === 'SYSTEM' && r.code === 'G3')).toBe(true);
    // The next day trades again.
    expect(rows.some((r) => r.kind === 'TAKEN' && r.day === '2026-12-23')).toBe(true);
  });

  it('a size of 0 is skipped with "size below one lot"', async () => {
    const rig = replayRig({ limits: { capital_rupees: 1000 } });
    await rig.playAll();
    const skipped = rig.db.journal({ mode: 'REPLAY' }).filter((r) => r.kind === 'SKIPPED');
    expect(skipped).toHaveLength(3);
    for (const r of skipped) expect(r).toMatchObject({ code: 'SIZE', reason: expect.stringContaining('size below one lot') });
  });
});
