// D84: one slow answer from Kite must not hold up the names behind it. PAPER on a mock Kite server. All prices are made-up.
import { afterEach, describe, expect, it } from 'vitest';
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
});
