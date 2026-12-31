// Figures for the Results screen. Closed trades only, net of charges.
export interface ClosedTrade {
  closedAt: number;
  day: string;
  net: number;
  gross: number;
  charges: number;
}
export interface SplitTrade extends ClosedTrade {
  underlying: string;
  kind: 'STOCK' | 'OPTION';
  reason: string;
  /** The PAPER test it was opened under (O13). */
  test?: string | undefined;
  /** "default", "tuned" or "other": the strategy values it was made with (D78). Left out where that is not asked. */
  set?: string | undefined;
}
/** One line of a split: the trades that share something. */
export interface Part {
  name: string;
  trades: number;
  wins: number;
  net: number;
}
export interface Splits {
  underlying: Part[];
  kind: Part[];
  reason: Part[];
  /** Only when a trade was opened under a PAPER test. */
  test?: Part[];
  /** Only when a trade was made with the tuned values or by a named strategy. */
  set?: Part[];
}
export const NO_TEST = 'No test';
export interface Results {
  trades: number;
  sessions: number;
  net: number;
  gross: number;
  charges: number;
  wins: number;
  losses: number;
  /** null when there are no trades. A result of exactly 0 is neither a win nor a loss. */
  winRatePct: number | null;
  largestLoss: number | null;
  longestLosingRun: number;
  /** null when there is no such trade. */
  averageWin: number | null;
  averageLoss: number | null;
  /** The largest drop of the running total below its highest point so far, starting from 0. null when it never fell. */
  deepestFall: number | null;
  /** What the winners made for each rupee the losers lost. null while nothing was lost. */
  profitFactor: number | null;
  curve: { ts: number; net: number }[];
}

/** The same trades several times, each time grouped another way. The largest loss comes first. */
export function splits(trades: SplitTrade[]): Splits {
  const by = (nameOf: (t: SplitTrade) => string): Part[] => {
    const parts = new Map<string, Part>();
    for (const t of trades) {
      const name = nameOf(t);
      const p = parts.get(name) ?? { name, trades: 0, wins: 0, net: 0 };
      parts.set(name, { ...p, trades: p.trades + 1, wins: p.wins + (t.net > 0 ? 1 : 0), net: p.net + t.net });
    }
    return [...parts.values()].sort((a, b) => a.net - b.net || a.name.localeCompare(b.name));
  };
  return {
    underlying: by((t) => t.underlying), kind: by((t) => t.kind), reason: by((t) => t.reason),
    ...(trades.some((t) => t.set !== undefined && t.set !== 'default' && t.set !== 'other') ? { set: by((t) => t.set ?? 'other') } : {}),
    ...(trades.some((t) => t.test) ? { test: by((t) => t.test ?? NO_TEST) } : {}),
  };
}

/** D107. */
export function profitFactor(nets: number[]): number | null {
  const lost = -nets.reduce((n, v) => n + Math.min(0, v), 0);
  return lost > 0 ? nets.reduce((n, v) => n + Math.max(0, v), 0) / lost : null;
}

export function summarise(trades: ClosedTrade[]): Results {
  const list = [...trades].sort((a, b) => a.closedAt - b.closedAt);
  const sum = (pick: (t: ClosedTrade) => number) => list.reduce((n, t) => n + pick(t), 0);
  const wins = list.filter((t) => t.net > 0).length;
  const worst = Math.min(0, ...list.map((t) => t.net));
  let run = 0;
  let longest = 0;
  let total = 0;
  let peak = 0;
  let fall = 0;
  const mean = (nets: number[]) => (nets.length === 0 ? null : Math.round(nets.reduce((n, v) => n + v, 0) / nets.length));
  const curve: Results['curve'] = [];
  for (const t of list) {
    run = t.net < 0 ? run + 1 : 0;
    longest = Math.max(longest, run);
    total += t.net;
    peak = Math.max(peak, total);
    fall = Math.min(fall, total - peak);
    curve.push({ ts: t.closedAt, net: total });
  }
  return {
    trades: list.length,
    sessions: new Set(list.map((t) => t.day)).size,
    net: total,
    gross: sum((t) => t.gross),
    charges: sum((t) => t.charges),
    wins,
    losses: list.filter((t) => t.net < 0).length,
    winRatePct: list.length === 0 ? null : (wins / list.length) * 100,
    largestLoss: worst < 0 ? worst : null,
    longestLosingRun: longest,
    averageWin: mean(list.filter((t) => t.net > 0).map((t) => t.net)),
    averageLoss: mean(list.filter((t) => t.net < 0).map((t) => t.net)),
    profitFactor: profitFactor(list.map((t) => t.net)),
    deepestFall: fall < 0 ? fall : null,
    curve,
  };
}
