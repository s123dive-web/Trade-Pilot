// S10: the only door to real orders. Nothing else may import brokers/kite/orders.ts, and a test checks that.
import type { LiveCheck } from '../core/live-gate.ts';
import { KiteBroker, type KiteBrokerDeps } from '../brokers/kite/orders.ts';
import { OrderRejected, type OrderRequest } from '../brokers/types.ts';
import type { Position } from '../engine/types.ts';

export interface LiveDoorDeps extends Omit<KiteBrokerDeps, 'allow'> {
  /** The seven checks of O7, worked out again on every call. */
  checks: () => LiveCheck[];
  /** D93: true while LIVE runs without the PAPER result. */
  stocksOnly: () => boolean;
  /** Open LIVE positions, from the database. */
  open: () => Position[];
}

/** An order only reduces risk when it closes no more than the app itself has open on that instrument. */
function reduces(req: OrderRequest, open: Position[]): boolean {
  return open.some((p) => p.instrument.id === req.instrument.id && p.side !== req.side && req.qty <= p.filledQty - p.exitedQty);
}

/**
 * Returns the LIVE broker. Every order that would open a trade is checked against the whole live gate (O7) at the moment it is sent.
 * Orders that only close what the app opened are always allowed, because a failed check must never trap an open position (D31).
 */
export function openLiveBroker(d: LiveDoorDeps): KiteBroker {
  const allow = (req: OrderRequest): void => {
    if (reduces(req, d.open())) return;
    const failed = d.checks().find((c) => !c.pass);
    if (failed) throw new OrderRejected(`live gate ${failed.id}: ${failed.name}`);
    if (req.type !== 'LIMIT') throw new OrderRejected('a trade may only be opened with a LIMIT order');
    if (req.instrument.kind !== 'STOCK' && d.stocksOnly()) throw new OrderRejected('LIVE trades stocks only until PAPER has made money with these rules');
    if (req.instrument.kind === 'INDEX' || (req.instrument.kind === 'OPTION' && req.side !== 'BUY')) throw new OrderRejected('options are only ever bought to open');
  };
  return new KiteBroker({ ...d, allow });
}
