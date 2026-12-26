// O5: in LIVE the broker's order book and positions are the truth, on the mock Kite. All prices are made-up.
import { describe, expect, it, vi } from 'vitest';
import { codes, conditions, inTrade, nextCheck, orders, signal, start, WAIT } from '../fixtures/live-steps.ts';

describe('O5 reconciliation', () => {
  it('a mismatch blocks entries at once, shows both values, exits go on, and it clears by itself', async () => {
    const s = await inTrade();
    s.kite.state.extraPositions = [{ exchange: 'NSE', tradingsymbol: 'MADEUP', product: 'MIS', quantity: 8 }];
    await nextCheck(s);
    await vi.waitFor(() => expect(conditions(s)).toContain('MISMATCH'), WAIT);
    const banner = s.rt.state().conditions.find((c) => c.id === 'MISMATCH')!;
    expect(banner).toMatchObject({ tone: 'bad', next: expect.stringContaining('NSE:MADEUP quantity: TradePilot 32, Zerodha 40') });
    // The exit still runs, and sells only what the app bought.
    s.setTime('15:10');
    await vi.waitFor(() => expect(s.rt.state().closed).toMatchObject([{ why: 'TIME', qty: 32 }]), WAIT);
    expect(conditions(s)).toContain('MISMATCH');
    s.kite.state.extraPositions = [];
    await nextCheck(s);
    await vi.waitFor(() => expect(conditions(s)).not.toContain('MISMATCH'), WAIT);
    expect(codes(s)).toEqual(['TAKEN', 'MISMATCH', 'TIME', 'MISMATCH']);
  }, 40_000);
  it('a mismatch before the signal means the trade is skipped with that reason', async () => {
    const s = await start({ at: '13:35' });
    s.kite.state.extraPositions = [{ exchange: 'NSE', tradingsymbol: 'NOTICK', product: 'MIS', quantity: -3 }];
    await nextCheck(s);
    await vi.waitFor(() => expect(conditions(s)).toContain('MISMATCH'), WAIT);
    await signal(s);
    await vi.waitFor(() => expect(s.db.journal({ mode: 'LIVE' }).filter((r) => r.kind === 'SKIPPED')).toMatchObject([{ code: 'MISMATCH' }]), WAIT);
    expect(s.kite.orderCalls()).toEqual([]);
  }, 30_000);
  it('delivery holdings and other products of the owner are not a mismatch', async () => {
    const s = await start({ at: '13:35' });
    s.kite.state.extraPositions = [{ exchange: 'NSE', tradingsymbol: 'NOTICK', product: 'CNC', quantity: 10 }];
    await nextCheck(s);
    await s.step();
    expect(conditions(s)).not.toContain('MISMATCH');
    await signal(s);
    await vi.waitFor(() => expect(orders(s)).toHaveLength(2), WAIT);
  }, 30_000);
  it('the owner closes the position in the Kite app: the stop-loss order goes, nothing is sold twice, and the real price counts', async () => {
    const s = await inTrade();
    s.kite.addOrder({ exchange: 'NSE', tradingsymbol: 'MADEUP', transaction_type: 'SELL', quantity: 32, filled_quantity: 32, pending_quantity: 0, status: 'COMPLETE', order_type: 'MARKET', average_price: 1530 });
    await nextCheck(s);
    await vi.waitFor(() => expect(s.rt.state().closed).toMatchObject([{ why: 'OUTSIDE', exit: 153000, qty: 32 }]), WAIT);
    expect(orders(s)).toEqual(['LIMIT BUY 32 COMPLETE', 'SL SELL 32 CANCELLED', 'MARKET SELL 32 COMPLETE']);
    await s.step();
    expect(conditions(s)).not.toContain('MISMATCH');
  }, 30_000);
  it('the owner sells part of it: the stop-loss order shrinks to what is left', async () => {
    const s = await inTrade();
    s.kite.addOrder({ exchange: 'NSE', tradingsymbol: 'MADEUP', transaction_type: 'SELL', quantity: 12, filled_quantity: 12, pending_quantity: 0, status: 'COMPLETE', order_type: 'MARKET', average_price: 1530 });
    await nextCheck(s);
    await vi.waitFor(() => expect(orders(s)[1]).toBe('SL SELL 20 TRIGGER PENDING'), WAIT);
    s.setTime('15:10');
    await vi.waitFor(() => expect(s.rt.state().closed).toMatchObject([{ why: 'TIME', qty: 32 }]), WAIT);
    expect(orders(s).at(-1)).toBe('MARKET SELL 20 COMPLETE');
  }, 30_000);
});
