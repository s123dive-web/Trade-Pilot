// D95: Zerodha refuses an order because of the account itself. On the mock Kite, all words and prices are made-up.
import { expect, it, vi } from 'vitest';
import { accountRefused, maskClientId } from '../../core/refusal.ts';
import { ACCOUNT_REFUSED_KEY } from '../../engine/engine.ts';
import { candlesToSignal, STOCK_WATCH } from '../fixtures/harness.ts';
import { codes, conditions, inTrade, orders, signal, start, WAIT, type Live } from '../fixtures/live-steps.ts';

const DORMANT = { status: 400, error_type: 'InputException', message: 'Your account is marked dormant as per exchange rules. Complete re-KYC to reactivate.' };
const refuse = (s: Live, message = DORMANT.message) => {
  s.kite.state.orderTrouble = (m) => (m === 'POST' ? { ...DORMANT, message } : null);
};

it('tells a refusal about the account from one about a stock, the price, the margin or the address', () => {
  for (const m of [DORMANT.message, 'KYC verification required', 'Your account is blocked for trading', 'Client is suspended', 'This account has been frozen by the exchange']) expect([m, accountRefused(m)]).toEqual([m, true]);
  for (const m of ['Insufficient funds. Required margin is 100', 'This stock is blocked for MIS', 'Price is outside the circuit limit', 'The IP is not allowed', 'Trading in this scrip is suspended', 'RMS:Blocked for nse_cm|MADEUP-EQ MIS Remarks: Blocked for MIS for entity account-AB1234 across exchange', 'Add funds to your account', 'live gate L4: PAPER', '']) expect([m, accountRefused(m)]).toEqual([m, false]);
});

it('S7: a client ID in the words of Zerodha is masked in both places they come in, and nothing else is', async () => {
  expect(maskClientId('entity account-AB1234 across, NIFTY2710525200CE at 11068.00, MADEUP2, order 261222000000001')).toBe('entity account-****34 across, NIFTY2710525200CE at 11068.00, MADEUP2, order 261222000000001');
  for (const id of ['ABC123', 'ABCD12', 'A12345']) expect(maskClientId(`Refused for ${id}.`)).toBe(`Refused for ****${id.slice(-2)}.`);
  expect(maskClientId('SWIGGY, NIFTY50, MIS, 11068.00, 202612')).toBe('SWIGGY, NIFTY50, MIS, 11068.00, 202612');
  const s = await start();
  refuse(s, `${'Made-up words. '.repeat(20)}Blocked for MIS for entity account-AB1234`);
  await signal(s);
  await vi.waitFor(() => expect(codes(s)).toContain('ORDER'), WAIT);
  const all = JSON.stringify([s.rt.state(), s.db.events('LIVE', 100), s.db.journal({ mode: 'LIVE' })]);
  expect(all).toContain('account-****34');
  expect(all).not.toContain('AB1234');
  s.kite.addOrder({ exchange: 'NSE', tradingsymbol: 'MADEUP', transaction_type: 'BUY', quantity: 1, status: 'REJECTED', status_message: 'Refused for AB1234' });
  const list = await s.rt['live']!.engine['d'].broker.orders();
  expect(list.map((o) => o.message)).toContain('Refused for ****34');
}, 20_000);

it('one such refusal stops new LIVE trades for the day with a banner, also after a restart, and the next day is free', async () => {
  const s = await start();
  refuse(s);
  await signal(s);
  await vi.waitFor(() => expect(codes(s)).toContain('ACCOUNT'), WAIT);
  await s.rt.settle();
  expect(s.kite.orderCalls()).toEqual(['POST']);
  expect(conditions(s)).toContain('ACCOUNT_REFUSED');
  expect(s.db.livePositions('LIVE')).toEqual([]);
  // The words are made up here, but real ones may hold the client ID, so the banner does not repeat them (S7).
  expect(JSON.stringify(s.rt.state().conditions)).not.toContain('dormant');

  s.kite.state.orderTrouble = () => null;
  await s.rt['live']!.engine.onCandles(STOCK_WATCH, candlesToSignal(0)); // the same signal once more
  await vi.waitFor(() => expect(s.db.journal({ mode: 'LIVE' }).filter((r) => r.kind === 'SKIPPED')).toMatchObject([{ code: 'ACCOUNT', reason: expect.stringContaining('because of the account itself') }]), WAIT);
  expect(s.kite.orderCalls()).toEqual(['POST']);
  expect(s.db.getKv(ACCOUNT_REFUSED_KEY)).toBe('2026-12-22'); // on disk, so a restart keeps it
  s.setTime('10:00', '2026-12-23');
  expect(conditions(s)).not.toContain('ACCOUNT_REFUSED');
}, 30_000);

it('switching to LIVE again tries again', async () => {
  const s = await start();
  s.db.setKv(ACCOUNT_REFUSED_KEY, '2026-12-22');
  expect(conditions(s)).toContain('ACCOUNT_REFUSED');
  await s.rt.switchMode('PAPER');
  expect(conditions(s)).not.toContain('ACCOUNT_REFUSED');
  expect(await s.goLive()).toEqual({ ok: true });
  expect(conditions(s)).not.toContain('ACCOUNT_REFUSED');
}, 20_000);

it('another refusal does not stop LIVE', async () => {
  const s = await start();
  refuse(s, 'Insufficient funds');
  await signal(s);
  await vi.waitFor(() => expect(codes(s)).toContain('ORDER'), WAIT);
  expect(conditions(s)).not.toContain('ACCOUNT_REFUSED');
}, 20_000);

it('an open trade can still be closed', async () => {
  const s = await inTrade();
  s.db.setKv(ACCOUNT_REFUSED_KEY, '2026-12-22');
  await s.rt.setKill(true);
  await vi.waitFor(() => expect(s.db.livePositions('LIVE')).toEqual([]), WAIT);
  expect(orders(s).at(-1)).toBe('MARKET SELL 32 COMPLETE');
}, 20_000);
