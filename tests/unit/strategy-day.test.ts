// D59: tuned values in the morning, default values once the morning's trades have closed. All prices are made-up.
import { afterEach, describe, expect, it } from 'vitest';
import { setForNow } from '../../core/strategy-day.ts';
import { fromIst } from '../../core/time.ts';
import type { Position } from '../../engine/types.ts';
import { closedPosition } from '../fixtures/live.ts';
import { paperServer } from '../fixtures/paper.ts';

const DAY = '2026-12-22';
const at = (time: string) => fromIst(DAY, time);
const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const c of closers.splice(0)) await c();
});

describe('D59 the set for this moment', () => {
  const set = (now: string, ...open: string[]) => setForNow(at(now), '11:00', () => open.map(at));
  it('stays tuned until the 11:00 candle has been handled', () => {
    expect([set('00:00'), set('09:45'), set('11:00'), set('11:04')]).toEqual(['tuned', 'tuned', 'tuned', 'tuned']);
    expect([set('11:05'), set('15:29')]).toEqual(['default', 'default']);
  });
  it('waits for every trade from the morning, and an afternoon trade does not bring the morning back', () => {
    expect(set('13:00', '10:30')).toBe('tuned');
    expect(set('13:00', '11:01', '12:00')).toBe('tuned');
    expect(set('13:00', '12:00')).toBe('default');
  });
});

describe('D59 in the running app', () => {
  const start = async (o: Parameters<typeof paperServer>[0]) => {
    const p = await paperServer(o);
    closers.push(p.close);
    return p;
  };
  const morning = (over: Partial<Position> = {}): Position => closedPosition(1, DAY, { state: 'OPEN', createdAt: at('10:30'), openedAt: at('10:30'), closedAt: null, exitPaise: null, exitReason: null, net: null, gross: null, charges: null, exitedQty: 0, ...over });

  it('moves on once the morning trade has closed, says so once, survives a restart, and starts the next day on tuned', async () => {
    const p = await start({ at: '10:59' });
    await p.rt.switchMode('PAPER');
    p.rt.changeStrategy('switch', undefined);
    const inUse = () => {
      const { signal, paper } = p.rt.getSettings();
      return [signal.ema_fast, signal.entry_to, paper.stop_loss_pct_options, paper.target_pct_options];
    };
    const [tuned, byDefault] = [[15, '11:00', 60, 300], [9, '14:45', 25, 50]];
    const said = () => p.db.events('PAPER', 50).filter((e) => e.text.startsWith('The morning is over')).length;
    p.rt.second();
    expect(inUse()).toEqual(tuned);
    p.db.savePosition(morning());
    p.setTime('12:30');
    expect([inUse(), said()]).toEqual([tuned, 0]);
    p.db.savePosition(closedPosition(1, DAY, { createdAt: at('10:30') }));
    p.rt.second();
    p.rt.second();
    expect([inUse(), said()]).toEqual([byDefault, 1]);
    // A trade from the afternoon is open, and the app restarts.
    p.db.savePosition(morning({ id: 'made-up-later', createdAt: at('12:15') }));
    const again = await start({ at: '12:40', db: p.db });
    expect(again.rt.getSettings()).toMatchObject({ strategy: { switchDaily: true }, signal: { ema_fast: 9 }, paper: { stop_loss_pct_options: 25 } });
    p.db.savePosition(closedPosition(1, DAY, { id: 'made-up-later' }));
    p.setTime('09:15', '2026-12-23');
    expect(inUse()).toEqual(tuned);
  });
  it('a trade in the afternoon is made with the default rules, stop-loss and target', async () => {
    const p = await start({ at: '13:44', watch: { indices: ['NIFTY'], stocks: [] } });
    p.rt.changeStrategy('switch', undefined);
    await p.rt.switchMode('PAPER');
    await p.zerodhaLogin();
    await p.step();
    await expect.poll(() => p.kite.subscribed.get(256265)).toBe('full');
    await p.candleCloses('13:45');
    await expect.poll(() => p.rt.state().open[0]?.state, { timeout: 8000 }).toBe('OPEN');
    const [pos] = p.db.positions('PAPER');
    expect(pos).toMatchObject({ stopPct: 25, targetPct: 50, rules: expect.stringContaining('ema_fast=9 ') });
    await p.rt.setKill(true);
    await expect.poll(() => p.rt.state().closed.length, { timeout: 5000 }).toBe(1);
    expect(p.kite.writes()).toEqual([]);
  }, 30_000);
  it('with the tuned set alone the same signal is not taken, because 13:45 is after its last entry', async () => {
    const p = await start({ at: '13:44', watch: { indices: ['NIFTY'], stocks: [] } });
    p.rt.changeStrategy('tuned', undefined);
    await p.rt.switchMode('PAPER');
    await p.zerodhaLogin();
    await p.step();
    await expect.poll(() => p.kite.subscribed.get(256265)).toBe('full');
    await p.candleCloses('13:45');
    expect(p.db.positions('PAPER')).toEqual([]);
  }, 30_000);
});
