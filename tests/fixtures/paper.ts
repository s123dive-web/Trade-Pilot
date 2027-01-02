// The real server in PAPER, on a mock Kite and a hand-set clock. All prices are made-up.
import { fromIst } from '../../core/time.ts';
import type { ChargesFile } from '../../core/costs.ts';
import type { Candle } from '../../core/types.ts';
import type { Db } from '../../server/db.ts';
import { fixtureRates, sampleCandles } from './load.ts';
import { mockKite, type MockKite } from './mock-kite.ts';
import { testServer } from './server.ts';

/** 21 to 23 Dec 2026 are trading days in this made-up file. */
export const HOLIDAYS = { verified_on: '2026-12-01', covers_from: '2026-12-01', covers_to: '2026-12-31', holidays: [{ date: '2026-12-25', name: 'Christmas' }] };
export const STOCK_TOKEN = 111;
export const NIFTY_TOKEN = 256265;
export const BANKNIFTY_TOKEN = 260105;
export const SENSEX_TOKEN = 265;
/** The sample candles, scaled to a made-up index level. 15.75 is near 24,000. */
export const niftyCandles = (x = 15.75): Candle[] => {
  return sampleCandles().map((c) => ({ ...c, open: Math.round(c.open * x), high: Math.round(c.high * x), low: Math.round(c.low * x), close: Math.round(c.close * x), volume: 0 }));
};

export async function paperServer(o: { at: string; day?: string; kite?: MockKite; db?: Db; watch?: { indices: string[]; stocks: string[] }; env?: Record<string, string>; steady?: () => number; holidays?: typeof HOLIDAYS; charges?: ChargesFile; backupDir?: string; historyPath?: string; timeMachinePath?: string } ) {
  const day = o.day ?? '2026-12-22';
  // Runs at normal speed from a chosen moment, because the engine waits in real time.
  let shift = fromIst(day, o.at) - Date.now();
  const now = () => Date.now() + shift;
  const kite = o.kite ?? (await mockKite());
  kite.state.now = now;
  kite.state.candles.set(STOCK_TOKEN, sampleCandles());
  kite.state.candles.set(NIFTY_TOKEN, niftyCandles());
  kite.state.candles.set(BANKNIFTY_TOKEN, niftyCandles(33.5));
  kite.state.candles.set(SENSEX_TOKEN, niftyCandles(52.5));
  const server = await testServer({ env: { ...kite.env, ...o.env }, now, ...(o.steady ? { steady: o.steady } : {}), charges: o.charges ?? fixtureRates, holidays: o.holidays ?? HOLIDAYS, ...(o.db ? { db: o.db } : {}), ...(o.backupDir ? { backupDir: o.backupDir } : {}), ...(o.historyPath ? { historyPath: o.historyPath } : {}), ...(o.timeMachinePath ? { timeMachinePath: o.timeMachinePath } : {}) });
  server.rt.changeSetting('watchlist', o.watch ?? { indices: [], stocks: ['MADEUP'] });

  // Prices stay at the open of the current candle.
  const openOf = (list: Candle[]) => (list.findLast((c) => c.ts <= now()) ?? list[0]!).open;
  /** price: a price in paise for MADEUP that a test sets by hand. */
  const live = { on: true, price: null as number | null };
  const beat = setInterval(() => {
    if (!live.on) return;
    const p = live.price ?? openOf(sampleCandles());
    const options = [...Array(3).keys()].flatMap((i) => [600 + i, 700 + i]).map((token) => ({ token, ltp: 15000, bid: 14995, ask: 15000 }));
    kite.tick({ token: STOCK_TOKEN, ltp: p, bid: p - 5, ask: p }, { token: NIFTY_TOKEN, ltp: openOf(niftyCandles()) }, { token: BANKNIFTY_TOKEN, ltp: openOf(niftyCandles(33.5)) }, { token: SENSEX_TOKEN, ltp: openOf(niftyCandles(52.5)) }, ...options);
  }, 15);

  /** Follows the login like a browser would, and hands the result to the server. */
  const zerodhaLogin = async () => {
    kite.state.redirect = 'http://localhost/kite/callback';
    const { url } = server.rt.startKiteLogin();
    const back = new URL((await fetch(url!, { redirect: 'manual' })).headers.get('location')!).searchParams;
    return server.rt.finishKiteLogin(back.get('request_token'), back.get('state'));
  };
  const step = async () => {
    server.rt.second();
    await server.rt.settle();
  };
  /** Lets the app read the candle that closes at hhmm twice, as D14 asks. */
  const candleCloses = async (hhmm: string) => {
    shift = fromIst(day, hhmm) - Date.now() + 36_000;
    await step();
    shift += 6_000;
    await step();
  };
  return {
    candleCloses,
    ...server, kite, live, zerodhaLogin, step, now,
    setTime: (hhmm: string, d = day) => {
      shift = fromIst(d, hhmm) - Date.now();
    },
    advance: (ms: number) => {
      shift += ms;
    },
    close: async () => {
      clearInterval(beat);
      await server.close();
      if (!o.kite) await kite.close();
    },
  };
}
