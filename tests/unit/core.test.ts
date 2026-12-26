import { describe, expect, it } from 'vitest';
import type { Instrument } from '../../core/types.ts';
import { computeCharges, grossPnl, missingCharges, type ChargesFile } from '../../core/costs.ts';
import { pickOption } from '../../core/contracts.ts';
import { rsi } from '../../core/indicators.ts';
import { formatRupees, roundToTick, toPaise } from '../../core/money.ts';
import { conditions, scan } from '../../core/signals.ts';
import { entrySide, exitLevels, sizePosition } from '../../core/sizing.ts';
import { dayStatus, fromIst, inEntryWindow, isSquareOffTime, istDateTime, nextSixAm } from '../../core/time.ts';
import { emptyRates, fixtureRates, ownerRates, sampleCandles, strategy } from '../fixtures/load.ts';

const cfg = strategy.signal;
const base = { emaFast: 101, emaSlow: 100, rsi: 60, adx: 25, vwap: 99 };

describe('O2 conditions at the edges', () => {
  const long = (over: Partial<typeof base>) => conditions({ ...base, ...over }, 100, true, cfg).long;
  const short = (over: Partial<typeof base>) => conditions({ ...base, emaFast: 99, vwap: 101, rsi: 40, ...over }, 100, true, cfg).short;
  it('RSI exactly 55 and exactly 70 count as LONG', () => {
    expect(long({ rsi: 55 })).toBe(true);
    expect(long({ rsi: 70 })).toBe(true);
    expect(long({ rsi: 54.9999 })).toBe(false);
    expect(long({ rsi: 70.0001 })).toBe(false);
  });
  it('RSI exactly 30 and exactly 45 count as SHORT', () => {
    expect(short({ rsi: 30 })).toBe(true);
    expect(short({ rsi: 45 })).toBe(true);
    expect(short({ rsi: 29.9999 })).toBe(false);
    expect(short({ rsi: 45.0001 })).toBe(false);
  });
  it('ADX exactly 20 counts', () => {
    expect(long({ adx: 20 })).toBe(true);
    expect(long({ adx: 19.9999 })).toBe(false);
  });
  it('equal EMAs, and close equal to VWAP, do not count', () => {
    expect(long({ emaFast: 100 })).toBe(false);
    expect(long({ vwap: 100 })).toBe(false);
  });
  it('an index skips the VWAP condition', () => {
    expect(conditions({ ...base, vwap: null }, 100, false, cfg).long).toBe(true);
    expect(conditions({ ...base, vwap: null }, 100, true, cfg).long).toBe(false);
  });
  it('an empty indicator means no condition', () => {
    expect(conditions({ ...base, adx: null }, 100, true, cfg)).toEqual({ long: false, short: false });
  });
  it('RSI is 100 when there is no loss', () => {
    expect(rsi(Array.from({ length: 15 }, (_, i) => i), 14)[14]).toBe(100);
  });
  it('does not look ahead: a shorter history gives the same rows', () => {
    const all = sampleCandles();
    expect(scan(all.slice(0, 44), true, cfg)).toEqual(scan(all, true, cfg).slice(0, 44));
  });
});

describe('time rules', () => {
  const at = (t: string) => fromIst('2026-12-23', t);
  it('entry window includes 09:45 and 14:45 and nothing outside', () => {
    const inside = (t: string) => inEntryWindow(at(t), cfg.entry_from, cfg.entry_to);
    expect(inside('09:45')).toBe(true);
    expect(inside('14:45')).toBe(true);
    expect(inside('09:44:59')).toBe(false);
    expect(inside('14:45:01')).toBe(false);
  });
  it('square-off starts at 15:10', () => {
    expect(isSquareOffTime(at('15:09:59'), cfg.square_off)).toBe(false);
    expect(isSquareOffTime(at('15:10'), cfg.square_off)).toBe(true);
  });
  it('the token day ends at 06:00 IST', () => {
    expect(istDateTime(nextSixAm(at('05:59:59')))).toBe('2026-12-23 06:00');
    expect(istDateTime(nextSixAm(at('06:00')))).toBe('2026-12-24 06:00');
    expect(istDateTime(nextSixAm(at('09:00')))).toBe('2026-12-24 06:00');
  });
  it('U8: an uncovered day is UNKNOWN, never TRADING', () => {
    const file = { verified_on: '2026-12-26', covers_from: '2026-01-01', covers_to: '2026-12-31', holidays: [{ date: '2026-12-25', name: 'Christmas' }] };
    expect(dayStatus(at('10:00'), file).kind).toBe('TRADING');
    expect(dayStatus(fromIst('2026-12-25', '10:00'), file)).toEqual({ kind: 'CLOSED', why: 'Market holiday: Christmas' });
    expect(dayStatus(fromIst('2026-12-26', '10:00'), file).kind).toBe('CLOSED');
    expect(dayStatus(fromIst('2027-01-04', '10:00'), file).kind).toBe('UNKNOWN');
    expect(dayStatus(at('10:00'), { verified_on: null, covers_from: null, covers_to: null, holidays: [] }).kind).toBe('UNKNOWN');
  });
});

describe('O2 option contract (made-up instruments)', () => {
  const opt = (expiry: string, strike: number, type: 'CE' | 'PE', lotSize = 65): Instrument => ({
    id: `NFO:NIFTY${expiry}${strike}${type}`, token: 1, symbol: `NIFTY${expiry}${strike}${type}`, exchange: 'NFO', kind: 'OPTION',
    underlying: 'NIFTY', lotSize, tickPaise: 5, expiry, strikePaise: strike * 100, optionType: type,
  });
  const chain = ['2026-12-22', '2026-12-29', '2027-01-05'].flatMap((e) => [24000, 24050, 24100].flatMap((s) => [opt(e, s, 'CE'), opt(e, s, 'PE')]));
  const pick = (dir: 'LONG' | 'SHORT', spot: number, today: string, list = chain) => pickOption(list, 'NIFTY', dir, toPaise(spot), today);

  it('LONG buys a CE and SHORT buys a PE at the nearest strike', () => {
    expect(pick('LONG', 24060, '2026-12-21')).toMatchObject({ ok: true, contract: { expiry: '2026-12-22', strikePaise: 2405000, optionType: 'CE' } });
    expect(pick('SHORT', 24080, '2026-12-21')).toMatchObject({ ok: true, contract: { strikePaise: 2410000, optionType: 'PE' } });
  });
  it('uses the next expiry when the nearest expires today', () => {
    expect(pick('LONG', 24060, '2026-12-22')).toMatchObject({ ok: true, contract: { expiry: '2026-12-29' } });
  });
  it('takes the lower strike on a tie, whatever the list order', () => {
    expect(pick('LONG', 24025, '2026-12-21')).toMatchObject({ contract: { strikePaise: 2400000 } });
    expect(pick('LONG', 24025, '2026-12-21', [...chain].reverse())).toMatchObject({ contract: { strikePaise: 2400000 } });
  });
  it('N6: no contract or no lot size stops with a reason, never a guess', () => {
    expect(pick('LONG', 24025, '2027-02-01')).toMatchObject({ ok: false });
    expect(pick('LONG', 24000, '2026-12-21', [opt('2026-12-22', 24000, 'CE', NaN)])).toMatchObject({ ok: false, reason: expect.stringContaining('Lot size') });
  });
});

describe('O3 sizer', () => {
  const size = (o: Partial<Parameters<typeof sizePosition>[0]>) =>
    sizePosition({ capitalPaise: toPaise(200000), riskPerTradePct: 2, maxPositionPct: 25, stopLossPct: 25, entryPaise: toPaise(150), lotSize: 65, ...o }).qty;
  it('build-notes check: ₹150 premium at 2% gives one NIFTY lot, at 1% gives 0', () => {
    expect(size({})).toBe(65);
    expect(size({ riskPerTradePct: 1 })).toBe(0);
  });
  it('the position cap limits stocks', () => {
    expect(size({ entryPaise: toPaise(1524.07), stopLossPct: 0.75, lotSize: 1 })).toBe(32);
  });
  it('rounds down to whole lots, never up', () => {
    expect(size({ capitalPaise: toPaise(243750), maxPositionPct: 100 })).toBe(130);
    expect(size({ capitalPaise: toPaise(243749.99), maxPositionPct: 100 })).toBe(65);
  });
  it('qty is 0 when the price is above the cap', () => {
    expect(size({ entryPaise: toPaise(60000), lotSize: 1 })).toBe(0);
  });
  it('options are only ever bought to open', () => {
    expect(entrySide('OPTION', 'SHORT')).toBe('BUY');
    expect(entrySide('OPTION', 'LONG')).toBe('BUY');
    expect(entrySide('STOCK', 'SHORT')).toBe('SELL');
  });
  it('stop and target sit on the right side of the entry', () => {
    expect(exitLevels(100000, 'BUY', 0.75, 1.5, 5)).toEqual({ stop: 99250, target: 101500 });
    expect(exitLevels(100000, 'SELL', 0.75, 1.5, 5)).toEqual({ stop: 100750, target: 98500 });
  });
});

/** Made-up rates with percentage brokerage for stocks, worked out by hand below. The owner's flat fixture rates are in answer-key.test.ts. */
const seg = { brokerage_cap_rupees: 10, stt_sell_pct: 0.02, sebi_pct: 0.0001, stamp_buy_pct: 0.002, gst_pct: 10 };
const LOWER_OF: ChargesFile = {
  verified_on: '2026-12-26',
  segments: {
    stock_intraday: { ...seg, brokerage_type: 'lower_of', brokerage_pct: 0.02, transaction_pct: { NSE: 0.002 } },
    index_options: { ...seg, brokerage_type: 'flat', brokerage_pct: null, transaction_pct: { NFO: 0.002, BFO: 0.002 } },
  },
};

describe('O5 cost formula (made-up rates, worked by hand)', () => {
  const orders = [
    { side: 'BUY' as const, qty: 100, pricePaise: toPaise(1000) },
    { side: 'SELL' as const, qty: 100, pricePaise: toPaise(1010) },
  ];
  it('stocks: every component', () => {
    // Buy 1,00,000 and sell 1,01,000. Brokerage: 0.02% is over ₹20, so the ₹10 cap applies twice.
    expect(computeCharges(orders, 'STOCK', 'NSE', LOWER_OF)).toEqual({
      brokerage: 2000, stt: 2000, transaction: 402, sebi: 20, stamp: 200, gst: 242, total: 4864,
    });
  });
  it('brokerage takes the percentage when it is below the cap', () => {
    const small = [{ side: 'BUY' as const, qty: 1, pricePaise: toPaise(1000) }];
    expect(computeCharges(small, 'STOCK', 'NSE', LOWER_OF).brokerage).toBe(20);
    expect(computeCharges(small, 'OPTION', 'NFO', LOWER_OF).brokerage).toBe(1000);
  });
  it('STT is on the sell side only and rounds to the rupee', () => {
    expect(computeCharges([orders[0]!], 'STOCK', 'NSE', LOWER_OF).stt).toBe(0);
    expect(computeCharges([{ side: 'SELL', qty: 1, pricePaise: toPaise(7400) }], 'STOCK', 'NSE', LOWER_OF).stt).toBe(100);
  });
  it('gross P&L works for long and short', () => {
    expect(grossPnl(orders)).toBe(toPaise(1000));
    expect(grossPnl([{ side: 'SELL', qty: 10, pricePaise: 1000 }, { side: 'BUY', qty: 10, pricePaise: 1200 }])).toBe(-2000);
  });
  it('U3: config/charges.json is complete, and one stock and one option trade cost what a hand calculation gives', () => {
    expect(missingCharges(ownerRates)).toEqual([]);
    // Buy 1,00,000 and sell 1,01,000: 20 + 20, STT 25.25 to 25, 0.00307% of 2,01,000 = 6.17, SEBI 0.20, stamp 3, GST 18% of 46.37 = 8.35.
    expect(computeCharges(orders, 'STOCK', 'NSE', ownerRates)).toEqual({ brokerage: 4000, stt: 2500, transaction: 617, sebi: 20, stamp: 300, gst: 835, total: 8272 });
    // 65 at 150, sold at 160: STT 15.60 to 16, 0.03553% of 20,150 = 7.16, SEBI 0.02, stamp 0.29, GST 18% of 47.18 = 8.49.
    const option = [{ side: 'BUY' as const, qty: 65, pricePaise: toPaise(150) }, { side: 'SELL' as const, qty: 65, pricePaise: toPaise(160) }];
    expect(computeCharges(option, 'OPTION', 'NFO', ownerRates)).toEqual({ brokerage: 4000, stt: 1600, transaction: 716, sebi: 2, stamp: 29, gst: 849, total: 7196 });
  });
  it('U3: an empty charges file is reported, and an empty rate throws instead of counting as 0', () => {
    expect(missingCharges(emptyRates)).toContain('verified_on');
    expect(missingCharges(emptyRates).length).toBeGreaterThan(10);
    expect(missingCharges(fixtureRates)).toEqual([]);
    expect(() => computeCharges(orders, 'STOCK', 'NSE', emptyRates)).toThrow(/rate missing/);
  });
});

describe('money', () => {
  it('uses Indian grouping', () => {
    expect(formatRupees(toPaise(100000), 0)).toBe('₹1,00,000');
    expect(formatRupees(-123456789)).toBe('−₹12,34,567.89');
  });
  it('rounds to a tick without float surprises', () => {
    expect(roundToTick(100.1 * 100, 5, 'up')).toBe(10010);
    expect(roundToTick(10012, 5, 'down')).toBe(10010);
  });
});
