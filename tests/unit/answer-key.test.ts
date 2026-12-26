import { describe, expect, it } from 'vitest';
import { scan } from '../../core/signals.ts';
import { istDateTime } from '../../core/time.ts';
import { expectedRows, hasAnswerKey, sampleCandles, strategy } from '../fixtures/load.ts';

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
  // The owner did not supply this file (DECISIONS D3). These stay open until it arrives.
  it.todo('5 sizing cases: NOT VERIFIED, answer_key.json was not supplied');
  it.todo('1 cost case with the owner fixture rates: NOT VERIFIED, answer_key.json was not supplied');
  it('fails as soon as answer_key.json exists, so it cannot be forgotten', () => {
    expect(hasAnswerKey, 'answer_key.json has arrived: replace the two todo tests with real ones').toBe(false);
  });
});
