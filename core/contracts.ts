// O2: which option an index signal buys. Expiry and lot size come only from the instruments list (U1, U2).
import type { Direction, Instrument } from './types.ts';

export type ContractPick = { ok: true; contract: Instrument } | { ok: false; reason: string };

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
