// O4: the twelve gates, checked in order. The first failure skips the signal.
import { formatRupees, PCT_ONE, scaledPct } from './money.ts';
import type { CircuitLimits, Direction, GateConfig, Mode, Quote, TradeKind } from './types.ts';
import { riskRoom } from './risk-room.ts';
import { MINUTE, inEntryWindow, isSquareOffTime, type DayStatus } from './time.ts';

export type GateId = 'G1' | 'G2' | 'G3' | 'G4' | 'G5' | 'G6' | 'G7' | 'G8' | 'G9' | 'G10' | 'G11' | 'G12';

export const GATE_NAMES: Record<GateId, string> = {
  G1: 'Kill switch is off',
  G2: 'Session is valid and today is a trading day',
  G3: 'Loss limits',
  G4: 'Trade and position counts',
  G5: 'No clash with another trade',
  G6: 'Liquidity',
  G7: 'Worth it after costs',
  G8: 'Time window',
  G9: 'Fresh prices',
  G10: 'Broker margin',
  G11: 'Room before the circuit limit',
  G12: 'Room in the daily loss limit',
};

/** G11: older limits than this are not used. */
export const CIRCUIT_MAX_AGE_MS = 15 * MINUTE;

export interface GateInput {
  mode: Mode;
  now: number;
  kind: TradeKind;
  direction: Direction;
  killOn: boolean;
  /** REPLAY needs no login and its days come from the sample file. */
  sessionValid: boolean;
  dayStatus: DayStatus;
  /** Realised plus open, net of charges, in paise. */
  dayPnl: number;
  capitalPaise: number;
  maxDailyLossPct: number;
  /** Stays true for the rest of the day once the limit is reached. */
  dayLossBreached: boolean;
  /** Why the weekly or total loss limit stops new trades, or null. LIVE only. */
  longLoss: string | null;
  tradesToday: number;
  maxTradesPerDay: number;
  openPositions: number;
  maxOpenPositions: number;
  busyOnUnderlying: boolean;
  /** Other indices with an open trade in the same direction. Empty for a stock. */
  sameWayIndices: string[];
  lastExitOnUnderlying: number | null;
  quote: Quote | null;
  /** From the same sizing function the Sizer uses (DECISIONS D1). */
  qty: number;
  targetProfit: number;
  estimatedCharges: number;
  signalCloseTs: number;
  entryFrom: string;
  entryTo: string;
  squareOff: string;
  /** null outside LIVE. */
  marginAvailable: number | null;
  orderValue: number;
  /** The name the owner watches. */
  name: string;
  /** null when they could not be read, and where they are not checked. */
  circuit: CircuitLimits | null;
  /** G12 (O23), in paise. Left out while the switch is off. */
  riskRoom?: { realised: number; openRisk: number; thisRisk: number } | undefined;
}

export interface GateResult {
  id: GateId;
  pass: boolean;
  detail: string;
}

type Check = (i: GateInput, c: GateConfig) => [boolean, string];

const CHECKS: [GateId, Check][] = [
  ['G1', (i) => [!i.killOn, i.killOn ? 'the kill switch is on' : 'the kill switch is off']],
  [
    'G2',
    (i) => {
      if (i.mode !== 'REPLAY' && !i.sessionValid) return [false, 'there is no valid Zerodha login for today'];
      if (i.dayStatus.kind === 'CLOSED') return [false, `the market is closed today (${i.dayStatus.why})`];
      if (i.dayStatus.kind === 'UNKNOWN') return [false, `it is not known whether today is a trading day (${i.dayStatus.why})`];
      return [true, i.mode === 'REPLAY' ? 'sample day' : 'logged in, trading day'];
    },
  ],
  [
    'G3',
    (i) => {
      const ok = !i.dayLossBreached && i.dayPnl > lossFloor(i.capitalPaise, i.maxDailyLossPct);
      if (ok && i.longLoss) return [false, i.longLoss];
      return [ok, ok ? 'no loss limit is reached' : `the daily loss limit of ${i.maxDailyLossPct}% was reached, so no new trades until the next trading day`];
    },
  ],
  [
    'G4',
    (i) => {
      if (i.tradesToday >= i.maxTradesPerDay) return [false, `${i.tradesToday} trades were already taken today, and the limit is ${i.maxTradesPerDay}`];
      if (i.openPositions >= i.maxOpenPositions) return [false, `${i.openPositions} positions are already open, and the limit is ${i.maxOpenPositions}`];
      return [true, `${i.tradesToday} trades today, ${i.openPositions} open`];
    },
  ],
  [
    'G5',
    (i, c) => {
      if (i.busyOnUnderlying) return [false, 'a position or order on this instrument is already open'];
      if (i.sameWayIndices.length >= c.max_same_way_index_trades) return [false, `${i.sameWayIndices.join(' and ')} ${i.sameWayIndices.length === 1 ? 'is' : 'are'} already in a trade in the same direction, and the indices move together, so this would be the same bet twice`];
      if (i.lastExitOnUnderlying !== null && i.now - i.lastExitOnUnderlying < c.cooldown_minutes * MINUTE) {
        return [false, `the last exit on this instrument was under ${c.cooldown_minutes} minutes ago`];
      }
      return [true, 'no open position or recent exit on this instrument'];
    },
  ],
  [
    'G6',
    (i, c) => {
      const q = i.quote;
      if (!q || !q.bid || !q.ask) return [false, 'the best bid or best ask is missing'];
      if (i.kind === 'OPTION' && q.ltp < c.min_option_price_rupees * 100) return [false, `the option price is below ₹${c.min_option_price_rupees}`];
      const max = i.kind === 'OPTION' ? c.max_spread_pct_options : c.max_spread_pct_stocks;
      const spread = ((q.ask - q.bid) / q.ltp) * 100;
      const text = `the gap between bid and ask is ${spread.toFixed(2)}%, and the limit is ${max}%`;
      return [!tooWide(q, max), text];
    },
  ],
  [
    'G7',
    (i, c) => {
      if (i.qty === 0) return [true, 'not checked, because the size is 0 and the Sizer will skip this'];
      const ok = i.targetProfit >= c.min_target_to_charges * i.estimatedCharges;
      return [ok, `the profit at target is ${ok ? 'at least' : 'under'} ${c.min_target_to_charges} times the round-trip charges`];
    },
  ],
  [
    'G8',
    (i) => {
      const ok = inEntryWindow(i.signalCloseTs, i.entryFrom, i.entryTo) && !isSquareOffTime(i.now, i.squareOff);
      return [ok, ok ? 'inside the entry window' : `outside the entry window of ${i.entryFrom} to ${i.entryTo}`];
    },
  ],
  [
    'G9',
    (i, c) => {
      const ok = i.quote !== null && i.now - i.quote.ts < c.max_tick_age_seconds * 1000;
      return [ok, ok ? 'the price is fresh' : `the last price is ${c.max_tick_age_seconds} seconds old or more`];
    },
  ],
  [
    'G10',
    (i) => {
      if (i.mode !== 'LIVE') return [true, 'only checked in LIVE'];
      const ok = i.marginAvailable !== null && i.marginAvailable >= i.orderValue;
      return [ok, ok ? 'the broker margin covers the order' : 'the broker margin does not cover the order, or is unknown'];
    },
  ],
  [
    'G11',
    (i, c) => {
      if (i.kind === 'OPTION') return [true, 'not checked: only stocks are'];
      if (i.mode === 'REPLAY') return [true, 'not checked in REPLAY'];
      const price = i.direction === 'SHORT' ? i.quote?.ask : i.quote?.bid;
      const known = i.circuit && i.circuit.upper > 0 && i.circuit.lower > 0 && i.now - i.circuit.ts <= CIRCUIT_MAX_AGE_MS;
      if (!known || !price) return [false, `the circuit limits of ${i.name} are not known`];
      const room = scaledPct(c.min_circuit_room_pct);
      const [side, limit] = i.direction === 'SHORT' ? (['upper', i.circuit!.upper] as const) : (['lower', i.circuit!.lower] as const);
      const at = BigInt(price) * PCT_ONE;
      // At its circuit limit a stock has no sellers, or no buyers, so the trade could not be closed. Only the side that hurts it counts.
      const ok = side === 'upper' ? at < BigInt(limit) * (PCT_ONE - room) : at > BigInt(limit) * (PCT_ONE + room);
      return [ok, `the price of ${formatRupees(price)} is ${ok ? `more than ${c.min_circuit_room_pct}%` : `${c.min_circuit_room_pct}% or less`} from the ${side} circuit limit of ${formatRupees(limit)}`];
    },
  ],
  [
    'G12',
    (i) => {
      if (i.mode === 'REPLAY' || !i.riskRoom) return [true, 'not checked'];
      if (i.qty === 0) return [true, 'not checked, because the size is 0 and the Sizer will skip this'];
      const limit = Math.abs(lossFloor(i.capitalPaise, i.maxDailyLossPct));
      const { realised, openRisk, thisRisk } = i.riskRoom;
      const { pass, dayIfAllStop } = riskRoom({ limit, realised, openRisk, thisRisk });
      const parts = `closed trades today ${formatRupees(realised)}, open trades can lose ${formatRupees(openRisk)} and this one ${formatRupees(thisRisk)} at their stop-losses`;
      return [pass, `${parts}. Together ${formatRupees(dayIfAllStop)}, which ${pass ? 'stays inside' : 'takes the day to'} the daily loss limit of ${formatRupees(limit)}`];
    },
  ],
];

/** G6. Integer comparison, so a spread of exactly the limit passes. */
export const tooWide = (q: Quote, maxPct: number): boolean => !q.bid || !q.ask || q.ask < q.bid || (q.ask - q.bid) * 100_000 > Math.round(maxPct * 1000) * q.ltp;

export function lossFloor(capitalPaise: number, maxLossPct: number): number {
  return -Math.round((capitalPaise * maxLossPct) / 100);
}

/** Runs the gates in order and stops at the first failure. */
export function runGates(input: GateInput, cfg: GateConfig): { results: GateResult[]; failed: GateResult | null } {
  const results: GateResult[] = [];
  for (const [id, check] of CHECKS) {
    const [pass, detail] = check(input, cfg);
    const result = { id, pass, detail };
    results.push(result);
    if (!pass) return { results, failed: result };
  }
  return { results, failed: null };
}
