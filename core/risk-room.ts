// O23: what the day would lose if every open trade and a new one ended at its stop-loss. Whole paise.
import type { Side } from './types.ts';

/** What one open trade loses at its stop-loss. A stop-loss that has passed the entry counts 0. */
export const riskAtStop = (p: { side: Side; qty: number; entryPaise: number; stopPaise: number }): number =>
  p.qty * Math.max(0, p.side === 'BUY' ? p.entryPaise - p.stopPaise : p.stopPaise - p.entryPaise);

export interface RoomInput {
  /** The daily loss limit as a positive amount. */
  limit: number;
  /** Net result of the trades closed today. It can be above zero. */
  realised: number;
  openRisk: number;
  thisRisk: number;
}
/** Exactly at the limit fails, as in G3. */
export function riskRoom(i: RoomInput): { pass: boolean; dayIfAllStop: number } {
  const dayIfAllStop = i.realised - i.openRisk - i.thisRisk;
  return { pass: dayIfAllStop > -i.limit, dayIfAllStop };
}
