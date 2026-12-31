// D93: LIVE without the PAPER result trades stocks only. On the mock Kite, all prices are made-up.
import { expect, it, vi } from 'vitest';
import { LIVE_LIMITS, liveServer } from '../fixtures/live.ts';
import { closers, codes, orders, signal, WAIT } from '../fixtures/live-steps.ts';

const small = { ...LIVE_LIMITS, capital_rupees: 50_000, max_position_pct: 70 };

it('an index signal is skipped with the reason, and no order leaves', async () => {
  const s = await liveServer({ at: '09:44', day: '2026-12-23', watch: { indices: ['NIFTY'], stocks: [] }, history: [1, 0] });
  closers.push(s.close);
  s.rt.changeSetting('live', small);
  expect(await s.goLive()).toEqual({ ok: true });
  await s.step();
  await vi.waitFor(() => expect(s.kite.subscribed.get(256265)).toBe('full'), WAIT);
  await s.candleCloses('09:45');
  await vi.waitFor(() => expect(s.db.journal({ mode: 'LIVE' })).toMatchObject([{ kind: 'SKIPPED', code: 'LIVE', underlying: 'NIFTY', reason: expect.stringContaining('stocks only') }]), WAIT);
  await s.rt.settle();
  expect(s.kite.state.orders).toEqual([]);
}, 20_000);

it('a stock signal opens a trade with a stop-loss order, sized on the small capital', async () => {
  const s = await liveServer({ history: [1, 0] });
  closers.push(s.close);
  s.rt.changeSetting('live', small);
  expect(await s.goLive()).toEqual({ ok: true });
  await s.step();
  await vi.waitFor(() => expect(s.kite.subscribed.get(111)).toBe('full'), WAIT);
  await signal(s);
  await vi.waitFor(() => expect(orders(s)).toEqual(['LIMIT BUY 22 COMPLETE', 'SL SELL 22 TRIGGER PENDING']), WAIT);
  expect(codes(s)).toEqual(['TAKEN']);
}, 20_000);
