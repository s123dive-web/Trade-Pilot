// D84: one slow answer from Kite must not hold up the names behind it. PAPER on a mock Kite server. All prices are made-up.
import { afterEach, describe, expect, it } from 'vitest';
import { MAX_STOCKS } from '../../core/setting-names.ts';
import { sampleCandles } from '../fixtures/load.ts';
import { BANKNIFTY_TOKEN, NIFTY_TOKEN, paperServer, SENSEX_TOKEN, STOCK_TOKEN } from '../fixtures/paper.ts';

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const c of closers.splice(0)) await c();
});
/** Four names, NIFTY first. Its answers from Kite come late. */
const slowNifty = async (lateMs: number) => {
  const p = await paperServer({ at: '13:44', watch: { indices: ['NIFTY', 'BANKNIFTY', 'SENSEX'], stocks: ['MADEUP'] } });
  closers.push(p.close);
  await p.rt.switchMode('PAPER');
  await p.zerodhaLogin();
  await p.step();
  p.kite.state.slow.set(NIFTY_TOKEN, lateMs);
  p.kite.state.historyLog.length = 0;
  /** Sets the clock to this many seconds after the 13:45 close and lets the app work once. */
  const at = async (seconds: number) => {
    p.setTime('13:45');
    p.advance(seconds * 1000);
    await p.step();
  };
  return { ...p, at };
};
const OTHERS = [BANKNIFTY_TOKEN, SENSEX_TOKEN, STOCK_TOKEN];

describe('D84: candle reads do not wait for each other', () => {
  it('the reads of one round are on their way together, and still spaced as Kite asks', async () => {
    const p = await slowNifty(4_000);
    await p.at(36);
    const log = [...p.kite.state.historyLog].sort((a, b) => a.asked - b.asked);
    expect(log.map((r) => r.token)).toEqual([NIFTY_TOKEN, ...OTHERS]);
    const nifty = log[0]!;
    // Every other name was asked for and answered while NIFTY's answer was still on its way.
    for (const r of log.slice(1)) expect(r.answered).toBeLessThan(nifty.answered);
    // Kite allows 3 historical requests a second, so the client leaves 350 ms between two. Sent at once, the gap would be near 0.
    for (let i = 1; i < log.length; i++) expect(log[i]!.asked - log[i - 1]!.asked).toBeGreaterThanOrEqual(200);
  }, 20_000);

  it('a slow answer costs only its own name the signal: the names behind it are checked in time', async () => {
    const p = await slowNifty(6_000);
    await p.at(36);
    expect(p.rt.connect().feed.stopped).toEqual([]);
    // Five seconds before the app gives up on this candle. NIFTY's second answer comes a second too late.
    await p.at(85);
    expect(p.rt.connect().feed.stopped).toEqual([expect.stringContaining('NIFTY: The 13:30 candle was not certain in time')]);
    const checked = p.db.journal({ mode: 'PAPER' }).filter((r) => r.kind === 'TAKEN' || r.kind === 'SKIPPED').map((r) => r.underlying);
    expect(checked).toContain('MADEUP');
    expect(checked).not.toContain('NIFTY');
  }, 30_000);

  it('Kite answers nothing at all: every name says so once, and no name is asked for twice in one round', async () => {
    const p = await slowNifty(0);
    p.kite.state.trouble = { status: 503, error_type: 'NetworkException' };
    const asked = () => p.kite.requests.filter((r) => r.path.startsWith('/instruments/historical/')).map((r) => Number(r.path.split('/')[3]));
    const before = asked().length;
    await p.at(36);
    expect(asked().slice(before).sort()).toEqual([NIFTY_TOKEN, ...OTHERS].sort());
    await p.at(95);
    expect(asked().slice(before + 4).sort()).toEqual([NIFTY_TOKEN, ...OTHERS].sort());
    const stopped = p.rt.connect().feed.stopped;
    expect(stopped).toHaveLength(4);
    for (const line of stopped) expect(line).toContain('13:30 candle did not arrive in time');
    expect(p.db.journal({ mode: 'PAPER' })).toEqual([]);
  }, 20_000);

  it('D92: a full watchlist is read twice in time, also when the last name answers 5 seconds late', async () => {
    const p = await paperServer({ at: '13:44' });
    closers.push(p.close);
    // One name has the & that some NSE symbols have. Flat prices, so no name has a signal.
    const names = Array.from({ length: MAX_STOCKS }, (_, i) => (i === 7 ? 'MADE&UP' : `FLAT${i}`));
    p.kite.state.lists = { ...p.kite.state.lists, NSE: [...p.kite.state.lists['NSE']!, ...names.map((n, i) => `${2001 + i},${i},${n},"MADE UP",0,,0,0.05,1,EQ,NSE,NSE`)] };
    names.forEach((_, i) => p.kite.state.candles.set(2001 + i, sampleCandles().map((c) => ({ ...c, open: 100_000, high: 100_000, low: 100_000, close: 100_000 }))));
    expect(p.rt.changeSetting('watchlist', { indices: ['NIFTY', 'BANKNIFTY', 'SENSEX'], stocks: names }).errors).toEqual({});
    p.kite.state.slow.set(2000 + MAX_STOCKS, 5_000);
    await p.rt.switchMode('PAPER');
    await p.zerodhaLogin();
    await p.step();
    p.setTime('13:45');
    p.advance(35_000);
    // The clock of this test runs at normal speed, so this takes as long as it would on a market day.
    const checked = () => p.db.events('PAPER', 50).map((r) => r.text).find((t) => t.includes('13:45 checked'));
    for (let i = 0; i < 200 && !checked(); i++) {
      await p.step();
      await new Promise((r) => setTimeout(r, 500));
    }
    expect(p.rt.connect().feed.stopped).toEqual([]);
    for (const n of names) expect(checked()).toContain(n);
  }, 180_000);
});
