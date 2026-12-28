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
}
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
  curve: { ts: number; net: number }[];
}

/** The same trades three times, each time grouped another way. The largest loss comes first. */
export function splits(trades: SplitTrade[]): Splits {
  const by = (key: 'underlying' | 'kind' | 'reason'): Part[] => {
    const parts = new Map<string, Part>();
    for (const t of trades) {
      const p = parts.get(t[key]) ?? { name: t[key], trades: 0, wins: 0, net: 0 };
      parts.set(t[key], { ...p, trades: p.trades + 1, wins: p.wins + (t.net > 0 ? 1 : 0), net: p.net + t.net });
    }
    return [...parts.values()].sort((a, b) => a.net - b.net || a.name.localeCompare(b.name));
  };
  return { underlying: by('underlying'), kind: by('kind'), reason: by('reason') };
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
    deepestFall: fall < 0 ? fall : null,
    curve,
  };
}
