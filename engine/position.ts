// The position state machine, and the figures that follow from a position's orders.
import { computeCharges, grossPnl, type ChargesFile, type ExecutedOrder } from '../core/costs.ts';
import type { OrderRecord, Position, PositionState } from './types.ts';

const NEXT: Record<PositionState, PositionState[]> = {
  ENTRY_PENDING: ['OPEN', 'NOT_FILLED', 'UNRESOLVED'],
  OPEN: ['EXITING', 'CLOSED', 'UNRESOLVED'],
  EXITING: ['CLOSED', 'UNRESOLVED'],
  CLOSED: [],
  NOT_FILLED: [],
  UNRESOLVED: [],
};

export const isLive = (p: Position): boolean => NEXT[p.state].length > 0;

export function moveTo(p: Position, state: PositionState): Position {
  if (!NEXT[p.state].includes(state)) throw new Error(`Position ${p.id} cannot go from ${p.state} to ${state}`);
  return { ...p, state };
}

const filledOf = (orders: OrderRecord[], purposes: OrderRecord['purpose'][]) => orders.filter((o) => purposes.includes(o.purpose) && o.filled > 0);
const sum = (orders: OrderRecord[]) => orders.reduce((n, o) => n + o.filled, 0);
const avg = (orders: OrderRecord[]) => Math.round(orders.reduce((n, o) => n + o.filled * o.avgPaise, 0) / sum(orders));

export interface Fills {
  entryQty: number;
  entryAvg: number;
  exitQty: number;
  exitAvg: number | null;
  open: number;
  executed: ExecutedOrder[];
}

export function fillsOf(orders: OrderRecord[]): Fills {
  const entries = filledOf(orders, ['ENTRY']);
  const exits = filledOf(orders, ['STOP', 'EXIT']);
  const entryQty = sum(entries);
  const exitQty = sum(exits);
  return {
    entryQty,
    entryAvg: entryQty ? avg(entries) : 0,
    exitQty,
    exitAvg: exitQty ? avg(exits) : null,
    open: entryQty - exitQty,
    executed: [...entries, ...exits].map((o) => ({ side: o.side, qty: o.filled, pricePaise: o.avgPaise })),
  };
}

/** Net result if everything still open were closed at markPaise. With nothing open, this is the final result. */
export function pnlOf(p: Position, fills: Fills, markPaise: number, charges: ChargesFile): { gross: number; charges: number; net: number } {
  if (fills.entryQty === 0) return { gross: 0, charges: 0, net: 0 };
  const executed: ExecutedOrder[] =
    fills.open > 0 ? [...fills.executed, { side: p.side === 'BUY' ? 'SELL' : 'BUY', qty: fills.open, pricePaise: markPaise }] : fills.executed;
  const gross = grossPnl(executed);
  const cost = computeCharges(executed, p.instrument.kind === 'OPTION' ? 'OPTION' : 'STOCK', p.instrument.exchange, charges).total;
  return { gross, charges: cost, net: gross - cost };
}
