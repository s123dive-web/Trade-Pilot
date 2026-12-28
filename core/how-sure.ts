// O12: how far a result can be told apart from luck. The formula is the one named in the spec (U11).

/** 95% of a standard normal distribution lies below this. */
const Z95 = 1.6449;
const SURE = 0.95;

export interface HowSure {
  n: number;
  /** Paise. */
  mean: number;
  /** The chance that the true average is above zero, 0 to 1. */
  chance: number;
  /** Trades it would take to reach 95% at this rate. null when the average is not above zero. */
  tradesNeeded: number | null;
}

/** The standard normal distribution function. Abramowitz and Stegun 26.2.17, off by less than 0.0000001. */
export function phi(x: number): number {
  const t = 1 / (1 + 0.2316419 * Math.abs(x));
  const tail = (Math.exp((-x * x) / 2) / Math.sqrt(2 * Math.PI)) * t * (0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  return x >= 0 ? 1 - tail : tail;
}

/** nets: closed trades in paise, after charges. null: too little to say anything. */
export function howSure(nets: number[]): HowSure | null {
  const n = nets.length;
  if (n < 2) return null;
  const average = (pick: (x: number) => number): number => nets.reduce((sum, x) => sum + pick(x), 0) / n;
  const mean = average((x) => x);
  const s = Math.sqrt(average((x) => (x - mean) ** 2));
  if (s === 0) return null;
  const q = mean / s;
  const g3 = average((x) => ((x - mean) / s) ** 3);
  const g4 = average((x) => ((x - mean) / s) ** 4);
  const d = 1 - g3 * q + ((g4 - 1) / 4) * q * q;
  if (d <= 0) return null;
  return { n, mean, chance: phi((q * Math.sqrt(n - 1)) / Math.sqrt(d)), tradesNeeded: q > 0 ? Math.ceil(1 + d * (Z95 / q) ** 2) : null };
}

/** The part after the average. O12 item 7, word for word. */
export function howSureText(h: HowSure | null): string {
  if (!h) return 'Too few trades to say whether this is more than luck.';
  if (h.tradesNeeded === null) return 'The average is not above zero.';
  const sure = h.chance >= SURE;
  // Never rounded across the 95% line, and never to a certainty.
  const pct = Math.round(h.chance * 100);
  const chance = `The chance that the true average is above zero is ${pct >= 100 ? 'more than 99%' : `about ${sure ? pct : Math.min(94, pct)}%`}.`;
  return sure ? chance : `${chance} Below 95% it can be luck. At this rate it would take about ${h.tradesNeeded.toLocaleString('en-IN')} trades to tell.`;
}
