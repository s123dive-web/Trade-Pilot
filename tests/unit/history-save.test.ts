// O16: saving past prices for "Paper on historical data". On a mock Kite server. All prices are made-up.
import { afterEach, describe, expect, it } from 'vitest';
import { KiteApi } from '../../brokers/kite/api.ts';
import { KiteHttp } from '../../brokers/kite/http.ts';
import { fromIst, MINUTE } from '../../core/time.ts';
import type { Candle } from '../../core/types.ts';
import { saveHistory } from '../../server/history-save.ts';
import { HistoryStore } from '../../server/history-store.ts';
import { mockKite } from '../fixtures/mock-kite.ts';

const closers: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of closers.splice(0)) await c();
});
const DAYS = ['2026-12-18', '2026-12-21', '2026-12-22'];
const flat = (day: string, count: number, step: number, price: number): Candle[] =>
  Array.from({ length: count }, (_, i) => ({ ts: fromIst(day, '09:15') + i * step * MINUTE, open: price, high: price, low: price, close: price, volume: 1 }));

async function setUp() {
  const kite = await mockKite();
  const store = new HistoryStore(':memory:');
  closers.push(kite.close, () => store.close());
  const now = fromIst('2026-12-22', '16:00');
  kite.state.now = () => now;
  for (const token of [256265, 111]) {
    kite.state.minutes.set(token, DAYS.flatMap((d) => flat(d, 375, 1, 2_400_000)));
    kite.state.candles.set(token, DAYS.flatMap((d) => flat(d, 25, 15, 2_400_000)));
  }
  // 24000 CE of 29 Dec trades in a few minutes of 22 Dec only.
  kite.state.minutes.set(601, flat('2026-12-22', 3, 1, 15_000));
  const api = new KiteApi(new KiteHttp({ root: kite.env.KITE_API_ROOT, apiKey: kite.apiKey, now: () => now, steady: () => performance.now() }));
  const { accessToken } = await api.login(kite.newRequestToken(), kite.apiSecret);
  const run = (pastExpiries: Record<string, Record<string, string>>) =>
    saveHistory({ api, token: accessToken, store, watch: { stocks: ['MADEUP'], indices: ['NIFTY'] }, pastExpiries, now: () => now, sleep: async () => {}, say: () => {} });
  return { kite, store, run };
}

describe('O16: past prices', () => {
  it('saves the options of the nearest expiry, and says which days are lost', async () => {
    const { kite, store, run } = await setUp();
    const r = await run({ NIFTY: { '2026-12-18': '2026-12-21', '2026-12-21': '2026-12-22', '2026-12-22': '2026-12-29' } });
    expect(r.days).toEqual(DAYS);
    expect(r.failed).toEqual([]);
    // The contracts of 21 Dec are gone from the list. Those of 22 Dec are still there on the evening they expire.
    expect(r.lost).toEqual([{ underlying: 'NIFTY', day: '2026-12-18', why: "the options of 21 Dec 2026 are not in Zerodha's list any more" }]);
    expect(store.bars('NFO:NIFTY26D2224000CE', 'minute', '2026-12-21')).toEqual([]);
    expect(store.bars('NFO:NIFTY26D2924000CE', 'minute', '2026-12-22')).toHaveLength(3);
    expect(store.bars('NFO:NIFTY26D2924000CE', 'minute', '2026-12-21')).toBeNull();
    expect(store.bars('NSE:MADEUP', 'minute', '2026-12-18')).toHaveLength(375);
    expect(store.bars('NSE:MADEUP', '15minute', '2026-12-22')).toHaveLength(25);
    expect(kite.writes()).toEqual([]);
  }, 20_000);

  it('never guesses an expiry: a day before the first known one is lost, and later days are remembered', async () => {
    const { store, run } = await setUp();
    const r = await run({});
    expect(r.lost.map((l) => [l.day, l.why])).toEqual([['2026-12-18', 'its nearest expiry is not known'], ['2026-12-21', 'its nearest expiry is not known']]);
    // Saved from the list of 22 Dec. It holds until that expiry comes.
    expect(store.nearest('NIFTY', '2026-12-22')).toBe('2026-12-29');
    expect(store.nearest('NIFTY', '2026-12-28')).toBe('2026-12-29');
    expect(store.nearest('NIFTY', '2026-12-29')).toBeNull();
  }, 20_000);

  it('a second run asks only for what is missing, and one refused name does not stop the others', async () => {
    const { kite, store, run } = await setUp();
    kite.state.minutes.delete(111);
    const past = { NIFTY: { '2026-12-18': '2026-12-29' } };
    await run(past);
    expect(store.bars('NSE:MADEUP', 'minute', '2026-12-18')).toBeNull();
    kite.state.minutes.set(111, flat('2026-12-18', 375, 1, 100));
    const before = kite.requests.length;
    await run(past);
    expect(kite.requests.slice(before).filter((q) => q.path.includes('historical')).map((q) => q.path)).toEqual(['/instruments/historical/111/minute']);
    expect(store.bars('NSE:MADEUP', 'minute', '2026-12-18')).toHaveLength(375);
  }, 30_000);
});
