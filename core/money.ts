// Integer paise helpers. Percentages are scaled to integers so floor() is exact at the boundary.

export const toPaise = (rupees: number): number => Math.round(rupees * 100);
export const toRupees = (paise: number): number => paise / 100;

const PCT_SCALE = 1_000_000;
/** 100% on the scale of scaledPct. */
export const PCT_ONE = BigInt(100 * PCT_SCALE);
export const scaledPct = (pct: number): bigint => BigInt(Math.round(pct * PCT_SCALE));

/** floor((amount × pctA) / (price × pctB)), computed exactly. */
export function floorRatio(amount: number, pctA: number, price: number, pctB: number): number {
  const den = BigInt(price) * scaledPct(pctB);
  if (den <= 0n) return 0;
  return Number((BigInt(amount) * scaledPct(pctA)) / den);
}

export function pctOf(paise: number, pct: number): number {
  return (paise * pct) / 100;
}

export function roundToTick(paise: number, tickPaise: number, how: 'nearest' | 'up' | 'down' = 'nearest'): number {
  const n = paise / tickPaise;
  // Trim float dust so 100.00000000001 does not round up a whole tick.
  const clean = Math.round(n * 1e6) / 1e6;
  const ticks = how === 'up' ? Math.ceil(clean) : how === 'down' ? Math.floor(clean) : Math.round(clean);
  return ticks * tickPaise;
}

/** ₹1,00,000.00 in Indian grouping. */
export function formatRupees(paise: number, decimals: 0 | 2 = 2): string {
  const n = new Intl.NumberFormat('en-IN', { minimumFractionDigits: decimals, maximumFractionDigits: decimals }).format(Math.abs(paise) / 100);
  return `${paise < 0 ? '−' : ''}₹${n}`;
}
