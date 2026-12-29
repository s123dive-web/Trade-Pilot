// The most money that was in open trades at any one moment (D90). For looking at only: no gate and no size reads it.
export interface Held {
  openedAt: number | null;
  /** null while the trade is open. */
  closedAt: number | null;
  entryPaise: number;
  filledQty: number;
}
export interface PeakUse {
  paise: number;
  /** When it was first that much. */
  ts: number;
  trades: number;
}

/** Each trade counts at its full entry price for as long as it is open. null when no trade was opened. */
export function peakUse(trades: Held[]): PeakUse | null {
  const steps = trades.flatMap((t) => {
    if (t.openedAt === null || t.filledQty <= 0) return [];
    const paise = t.entryPaise * t.filledQty;
    return [{ ts: t.openedAt, paise, trades: 1 }, ...(t.closedAt === null ? [] : [{ ts: t.closedAt, paise: -paise, trades: -1 }])];
  });
  // At the same moment money comes back before it goes out again. A trade opened and closed in one moment held no money.
  steps.sort((a, b) => a.ts - b.ts || a.trades - b.trades);
  let paise = 0;
  let open = 0;
  let peak: PeakUse | null = null;
  for (const s of steps) {
    paise += s.paise;
    open += s.trades;
    if (paise > (peak?.paise ?? 0)) peak = { paise, ts: s.ts, trades: open };
  }
  return peak;
}
