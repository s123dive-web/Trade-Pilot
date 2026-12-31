// O2: which option an index signal buys. Expiry and lot size come only from the instruments list (U1, U2).
import type { Direction, Instrument } from './types.ts';

export type ContractPick = { ok: true; contract: Instrument } | { ok: false; reason: string };

/** The options that would insure a future: puts for a bought one, calls for a sold one. In the money, nearest expiry, nearest strikes first (D105). */
export function insurers(all: Instrument[], underlying: string, direction: Direction, spotPaise: number, today: string, most: number): Instrument[] {
  const up = direction === 'LONG';
  const usable = all.filter((i) => i.kind === 'OPTION' && i.underlying === underlying && i.optionType === (up ? 'PE' : 'CE') && i.expiry !== undefined && i.expiry > today && i.strikePaise !== undefined && (up ? i.strikePaise > spotPaise : i.strikePaise < spotPaise));
  const expiry = usable.map((i) => i.expiry!).sort()[0];
  return usable.filter((i) => i.expiry === expiry).sort((a, b) => Math.abs(a.strikePaise! - spotPaise) - Math.abs(b.strikePaise! - spotPaise)).slice(0, most);
}
/**
 * A bought future with a bought put of some strike wins and loses the same as the bought call of that strike, and the mirror for a sold one.
 * So the option with the highest volume among the insurers gives the strike, and the other option of that strike is the trade.
 */
export function pickInsured(all: Instrument[], underlying: string, direction: Direction, list: Instrument[], volumes: ReadonlyMap<string, number>): ContractPick {
  const busiest = list.reduce<Instrument | null>((best, i) => ((volumes.get(i.id) ?? 0) > (best ? volumes.get(best.id)! : 0) ? i : best), null);
  if (!busiest) return { ok: false, reason: `The traded volume of the in-the-money ${underlying} options is not known` };
  const type = direction === 'LONG' ? 'CE' : 'PE';
  const same = all.filter((i) => i.kind === 'OPTION' && i.underlying === underlying && i.optionType === type && i.strikePaise === busiest.strikePaise && i.expiry === busiest.expiry);
  if (same.length === 0) return { ok: false, reason: `No ${underlying} ${busiest.strikePaise! / 100} ${type} of ${busiest.expiry} in the instruments list` };
  return pickOption(same, underlying, direction, busiest.strikePaise!, '');
}

export function pickOption(all: Instrument[], underlying: string, direction: Direction, spotPaise: number, today: string): ContractPick {
  const type = direction === 'LONG' ? 'CE' : 'PE';
  const usable = all.filter(
    (i) => i.kind === 'OPTION' && i.underlying === underlying && i.optionType === type && i.expiry !== undefined && i.expiry > today && i.strikePaise !== undefined,
  );
  // "expiry > today" is what skips a contract that expires today.
  const expiry = usable.reduce<string | null>((min, i) => (min === null || i.expiry! < min ? i.expiry! : min), null);
  if (expiry === null) return { ok: false, reason: `No ${underlying} ${type} expiring after ${today} in the instruments list` };
  const chain = usable.filter((i) => i.expiry === expiry).sort((a, b) => a.strikePaise! - b.strikePaise!);
  // Lowest strike first and strict "<", so a tie keeps the lower strike.
  const contract = chain.reduce((best, i) => (Math.abs(i.strikePaise! - spotPaise) < Math.abs(best.strikePaise! - spotPaise) ? i : best));
  if (!Number.isInteger(contract.lotSize) || contract.lotSize < 1) return { ok: false, reason: `Lot size for ${contract.symbol} is missing in the instruments list` };
  if (!Number.isInteger(contract.tickPaise) || contract.tickPaise < 1) return { ok: false, reason: `Tick size for ${contract.symbol} is missing in the instruments list` };
  return { ok: true, contract };
}
