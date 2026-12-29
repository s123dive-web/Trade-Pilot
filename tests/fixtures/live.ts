// The real server with the LIVE gate satisfied, on the mock Kite. No real order can leave this machine. All prices are made-up.
import { randomBytes } from 'node:crypto';
import { rulesOf } from '../../core/live-gate.ts';
import { fromIst } from '../../core/time.ts';
import type { Position } from '../../engine/types.ts';
import { Db } from '../../server/db.ts';
import { fixtureRates, strategy } from './load.ts';
import { STOCK } from './harness.ts';
import { paperServer } from './paper.ts';

export const LIVE_LIMITS = {
  capital_rupees: 200_000, risk_per_trade_pct: 2, max_position_pct: 25, max_daily_loss_pct: 4, stop_loss_pct_options: 25, target_pct_options: 50, stop_loss_pct_stocks: 0.75, target_pct_stocks: 1.5,
  max_open_positions: 2, max_trades_per_day: 4, max_weekly_loss_pct: 8, max_total_loss_pct: 15,
};
export const STATIC_IP = '203.0.113.7'; // what the mock's address check answers

export function closedPosition(n: number, day: string, over: Partial<Position> = {}): Position {
  const at = fromIst(day, '11:00') + n;
  return {
    id: `made-up-${over.mode ?? 'PAPER'}-${n}`, mode: 'PAPER', day, instrument: STOCK, underlying: 'MADEUP', direction: 'LONG', side: 'BUY', state: 'CLOSED', plannedQty: 1, filledQty: 1, exitedQty: 1, entryPaise: 1000, exitPaise: 1000,
    stopPaise: 990, targetPaise: 1010, stopPct: LIVE_LIMITS.stop_loss_pct_stocks, targetPct: LIVE_LIMITS.target_pct_stocks, rules: rulesOf(strategy.signal), profitCheck: true, createdAt: at, openedAt: at, closedAt: at + 1000, exitReason: 'TIME', gross: 200, charges: 100, net: 100, ...over,
  };
}
/** Made-up PAPER history: `trades` closed trades spread over `sessions` days in November. */
export function paperHistory(db: Db, sessions = 10, trades = 30): void {
  for (let n = 0; n < trades; n++) db.savePosition(closedPosition(n, `2026-11-${String(1 + (n % sessions)).padStart(2, '0')}`));
}

/** The same for every server of a test run, so a restarted one can read the stored Zerodha session. */
const DATA_KEY = randomBytes(32).toString('base64');

type Options = Omit<Parameters<typeof paperServer>[0], 'at'> & { at?: string; history?: [number, number]; ready?: boolean };
/** ready: false leaves out everything the owner does by hand, so a test can do it one by one. */
export async function liveServer(o: Options = {}) {
  const { history = [10, 30], ready = true, at = '13:44', env, db = new Db(':memory:'), ...rest } = o;
  if (!o.db) paperHistory(db, ...history);
  const p = await paperServer({ at, db, env: { LIVE_TRADING_ENABLED: 'true', DATA_KEY, ...env }, charges: { ...fixtureRates, verified_on: '2026-12-01' }, ...rest });
  if (ready) {
    p.rt.changeSetting('live', LIVE_LIMITS);
    p.rt.changeSetting('server', { static_ip: STATIC_IP });
    p.rt.paperResultsSeen();
    await p.rt.checkIp();
    await p.zerodhaLogin();
  }
  const goLive = () => p.rt.switchMode('LIVE', 'TRADE REAL MONEY');
  return { ...p, goLive };
}
