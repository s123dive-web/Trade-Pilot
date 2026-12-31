// D94: closing the open PAPER trades and going LIVE in one step. On the mock Kite, all prices are made-up.
import { expect, it, vi } from 'vitest';
import { LIVE_LIMITS, liveServer } from '../fixtures/live.ts';
import { closers, WAIT } from '../fixtures/live-steps.ts';

const PHRASE = 'TRADE REAL MONEY';
const inPaper = async (capital = 50_000) => {
  const s = await liveServer();
  closers.push(s.close);
  s.rt.changeSetting('live', { ...LIVE_LIMITS, capital_rupees: capital });
  expect(await s.rt.switchMode('PAPER')).toEqual({ ok: true });
  await s.step();
  await vi.waitFor(() => expect(s.kite.subscribed.get(111)).toBe('full'), WAIT);
  await s.candleCloses('13:45');
  await vi.waitFor(() => expect(s.rt.state().open).toMatchObject([{ state: 'OPEN' }]), WAIT);
  return s;
};

it('closes the PAPER trade at the current price, keeps its result in PAPER, and starts LIVE without a real order', async () => {
  const s = await inPaper();
  expect(s.rt.liveInfo().paperOpen).toBe(1);
  // Without the owner's word for it, an open PAPER trade still stops the switch.
  expect(await s.goLive()).toEqual({ ok: false, why: expect.stringContaining('A PAPER position is open') });
  expect(s.rt.liveInfo().paperOpen).toBe(1);
  const going = s.rt.switchMode('LIVE', PHRASE, true);
  await vi.waitFor(async () => expect(await s.rt.switchMode('PAPER')).toEqual({ ok: false, why: expect.stringContaining('already closing') }), WAIT);
  expect(await going).toEqual({ ok: true });
  expect(s.rt.currentMode().mode).toBe('LIVE');
  expect(s.db.livePositions('PAPER')).toEqual([]);
  expect(s.db.positions('PAPER', '2026-12-22')).toMatchObject([{ state: 'CLOSED', exitReason: 'SWITCH' }]);
  expect(s.db.positions('LIVE')).toEqual([]);
  expect(s.kite.orderCalls()).toEqual([]);
}, 30_000);

it('closes nothing when LIVE could not start anyway, or the phrase is wrong', async () => {
  const s = await inPaper();
  expect(await s.rt.switchMode('LIVE', 'yes', true)).toEqual({ ok: false, why: expect.stringContaining(PHRASE) });
  s.rt.changeSetting('server', { static_ip: '' });
  expect(await s.rt.switchMode('LIVE', PHRASE, true)).toEqual({ ok: false, why: expect.stringMatching(/^L5/) });
  expect(s.db.livePositions('PAPER')).toMatchObject([{ state: 'OPEN', exitReason: null }]);
  expect(s.rt.currentMode().mode).toBe('PAPER');
}, 30_000);

it('the live gate is checked again after the close: a loss that turns the PAPER result negative keeps LIVE shut', async () => {
  const s = await inPaper(200_000);
  expect(await s.rt.switchMode('LIVE', PHRASE, true)).toEqual({ ok: false, why: expect.stringMatching(/^The PAPER trades are closed, but LIVE did not start\. L4/) });
  expect(s.db.livePositions('PAPER')).toEqual([]);
  expect(s.rt.currentMode().mode).toBe('PAPER');
}, 30_000);

it('without a price LIVE does not start, and the app says so', async () => {
  const s = await inPaper();
  s.live.on = false;
  await new Promise((r) => setTimeout(r, 200));
  expect(await s.rt.switchMode('LIVE', PHRASE, true)).toEqual({ ok: false, why: expect.stringContaining('1 PAPER trade is still waiting for a price') });
  expect(s.rt.currentMode().mode).toBe('PAPER');
  s.live.on = true;
  await vi.waitFor(() => expect(s.db.livePositions('PAPER')).toEqual([]), WAIT);
  expect(await s.goLive()).toEqual({ ok: true });
}, 40_000);
