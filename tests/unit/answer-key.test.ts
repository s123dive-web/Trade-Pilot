import { describe, expect, it } from 'vitest';
import { computeCharges, grossPnl, type ExecutedOrder } from '../../core/costs.ts';
import { toPaise } from '../../core/money.ts';
import { scan } from '../../core/signals.ts';
import { sizePosition } from '../../core/sizing.ts';
import { istDateTime } from '../../core/time.ts';
import { answerKey, expectedRows, fixtureRates, sampleCandles, strategy } from '../fixtures/load.ts';

describe('O1.2 expected_indicators.csv', () => {
  const got = scan(sampleCandles(), true, strategy.signal);
  const want = expectedRows();

  it('has one row per candle', () => {
    expect(got).toHaveLength(75);
    expect(want).toHaveLength(75);
  });
  it.each(['emaFast', 'emaSlow', 'rsi', 'adx', 'vwap'] as const)('%s matches within 0.0001 on every candle', (key) => {
    want.forEach((w, i) => {
      const g = got[i]!;
      expect(istDateTime(g.ts)).toBe(w.ts);
      if (w[key] === null) expect(g[key], w.ts).toBeNull();
      else expect(Math.abs(g[key]! - w[key]!), `${w.ts} ${key}`).toBeLessThanOrEqual(0.0001);
    });
  });
  it('conditions and signals match on every candle', () => {
    expect(got.map((g) => [g.long, g.short, g.signal])).toEqual(want.map((w) => [w.long, w.short, w.signal]));
  });
  it('gives exactly the three expected signals', () => {
    expect(got.filter((g) => g.signal !== 'NONE').map((g) => [istDateTime(g.ts), g.signal])).toEqual([
      ['2026-12-22 13:30', 'LONG'],
      ['2026-12-23 09:30', 'SHORT'],
      ['2026-12-23 13:15', 'SHORT'],
    ]);
  });
});

describe('O1.2 answer_key.json', () => {
  it('the three signals, with their closing prices', () => {
    const got = scan(sampleCandles(), true, strategy.signal).filter((g) => g.signal !== 'NONE');
    expect(got.map((g) => ({ candle_start: istDateTime(g.ts), signal: g.signal, close: g.close / 100 }))).toEqual(answerKey.signals);
  });
  it('has 5 sizing cases', () => {
    expect(answerKey.sizing_cases).toHaveLength(5);
  });
  it.each(answerKey.sizing_cases)('sizing: $name', (c) => {
    const { qty } = sizePosition({ capitalPaise: toPaise(c.capital), riskPerTradePct: c.risk_pct, maxPositionPct: c.max_pos_pct, stopLossPct: c.sl_pct, entryPaise: toPaise(c.entry), lotSize: c.lot });
    expect(qty).toBe(c.expected_qty);
  });
  it('the cost case, every component within 0.01 rupees', () => {
    const { buy_value, sell_value, expected, gross_pnl, net_pnl } = answerKey.cost_case;
    const orders: ExecutedOrder[] = [{ side: 'BUY', qty: 1, pricePaise: toPaise(buy_value) }, { side: 'SELL', qty: 1, pricePaise: toPaise(sell_value) }];
    const c = computeCharges(orders, 'OPTION', 'NFO', fixtureRates);
    const got = { brokerage: c.brokerage, stt: c.stt, txn: c.transaction, sebi: c.sebi, stamp: c.stamp, gst: c.gst, total: c.total };
    for (const [k, v] of Object.entries(expected)) expect(Math.abs(got[k as keyof typeof got] - Math.round(v * 100)), k).toBeLessThanOrEqual(1);
    expect(grossPnl(orders)).toBe(toPaise(gross_pnl));
    expect(Math.abs(grossPnl(orders) - c.total - toPaise(net_pnl))).toBeLessThanOrEqual(1);
  });
  it('REPLAY uses the fixture rates of the answer key', () => {
    const f = answerKey.cost_fixture_rates;
    for (const s of Object.values(fixtureRates.segments)) {
      expect(s).toMatchObject({ brokerage_type: 'flat', brokerage_cap_rupees: f.brokerage_flat, stt_sell_pct: f.stt_sell_pct, sebi_pct: f.sebi_pct, stamp_buy_pct: f.stamp_buy_pct, gst_pct: f.gst_pct });
      expect(new Set(Object.values(s.transaction_pct))).toEqual(new Set([f.txn_pct]));
    }
  });
});
