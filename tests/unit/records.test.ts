// D54: what the app keeps for judging PAPER afterwards. All prices are made-up.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fromIst } from '../../core/time.ts';
import { Db } from '../../server/db.ts';
import { gapText, missedSession, Records, type RecordStore } from '../../server/records.ts';
import { sampleCandles } from '../fixtures/load.ts';
import { HOLIDAYS, paperServer } from '../fixtures/paper.ts';

const DAY = '2026-12-22';
const at = (hhmm: string, day = DAY) => fromIst(day, hhmm);
const rig = (db = new Db(':memory:')) => {
  const said: string[] = [];
  return { db, said, records: new Records({ store: db, holidays: HOLIDAYS, say: (text) => said.push(text) }) };
};
const TAIL = 'No 15-minute checks ran and open trades were not watched in that time';

describe('D54: times when nothing was watched', () => {
  it('only time inside the market hours of a trading day counts', () => {
    const missed = (from: number, to: number) => missedSession(from, to, HOLIDAYS);
    expect(missed(at('11:36'), at('13:08'))).toBe(true);
    expect(missed(at('16:00'), at('23:00'))).toBe(false);
    expect(missed(at('16:00', '2026-12-21'), at('09:10'))).toBe(false);
    expect(missed(at('16:00', '2026-12-21'), at('09:16'))).toBe(true);
    expect(missed(at('15:29'), at('16:00'))).toBe(true);
    expect(missed(at('15:30'), at('16:00'))).toBe(false);
    // 25 Dec is a holiday in the test list, 26 and 27 Dec are a weekend.
    expect(missed(at('10:00', '2026-12-25'), at('12:00', '2026-12-25'))).toBe(false);
    expect(missed(at('10:00', '2026-12-26'), at('12:00', '2026-12-26'))).toBe(false);
    expect(missed(at('16:00', '2026-12-24'), at('09:00', '2026-12-28'))).toBe(false);
    expect(missed(at('16:00', '2026-12-24'), at('09:16', '2026-12-28'))).toBe(true);
    // A day the holiday list does not cover is not known to be a trading day.
    expect(missed(at('10:00', '2027-01-04'), at('12:00', '2027-01-04'))).toBe(false);
  });

  it('a pause of more than a minute in market hours is saved and shown once, in plain words', () => {
    const { db, said, records } = rig();
    records.second(at('11:35'), 'PAPER', () => []);
    records.second(at('11:36'), 'PAPER', () => []);
    expect(said).toEqual([]);
    records.second(at('13:08:39'), 'PAPER', () => []);
    records.second(at('13:08:40'), 'PAPER', () => []);
    expect(said).toEqual([`This computer was asleep, or the app was paused, from 11:36 to 13:08. ${TAIL}`]);
    expect(db.gaps()).toEqual([{ mode: 'PAPER', kind: 'ASLEEP', from: at('11:36'), to: at('13:08:39') }]);
  });

  it('a pause at night, a pause in REPLAY and a clock that goes back are not saved', () => {
    const { db, said, records } = rig();
    records.second(at('20:00'), 'PAPER', () => []);
    records.second(at('23:00'), 'PAPER', () => []);
    records.second(at('11:00'), 'REPLAY', () => []);
    records.second(at('12:00'), 'REPLAY', () => []);
    records.second(at('10:00'), 'PAPER', () => []);
    expect(said).toEqual([]);
    expect(db.gaps()).toEqual([]);
  });

  it('after a restart, the time the app was not running is saved too, but not a restart of a few seconds', () => {
    const first = rig();
    first.records.started(at('11:30'), 'PAPER');
    first.records.second(at('11:36'), 'PAPER', () => []);
    expect(first.said).toEqual([`This computer was asleep, or the app was paused, from 11:30 to 11:36. ${TAIL}`]);
    const quick = rig(first.db);
    quick.records.started(at('11:36:03'), 'PAPER');
    expect(quick.said).toEqual([]);
    const late = rig(first.db);
    late.records.started(at('11:46'), 'PAPER');
    expect(late.said).toEqual([`The app was not running from 11:36 to 11:46. ${TAIL}`]);
    expect(first.db.gaps().map((g) => g.kind)).toEqual(['ASLEEP', 'STOPPED']);
  });

  it('a pause over several days names the days', () => {
    expect(gapText({ kind: 'STOPPED', from: at('15:00', '2026-12-24'), to: at('09:20', '2026-12-28') })).toBe(`The app was not running from 24 Dec, 15:00 to 28 Dec, 09:20. ${TAIL}`);
  });
});

describe('D54: open trades and candles', () => {
  it('the result of an open trade is saved once a minute, and never in REPLAY', () => {
    const { db, records } = rig();
    const open = vi.fn(() => [{ positionId: 'p1', last: 10_500, quoteTs: at('11:36') - 400, gross: 2_000, net: 1_850 }]);
    for (const t of ['11:36:00', '11:36:01', '11:36:30', '11:37:00']) records.second(at(t), 'PAPER', open);
    records.second(at('11:38:00'), 'REPLAY', open);
    expect(open).toHaveBeenCalledTimes(2);
    expect(db.marks('p1')).toEqual([
      { positionId: 'p1', ts: at('11:36'), last: 10_500, quoteTs: at('11:36') - 400, gross: 2_000, net: 1_850 },
      { positionId: 'p1', ts: at('11:37'), last: 10_500, quoteTs: at('11:36') - 400, gross: 2_000, net: 1_850 },
    ]);
    expect(db.marks('p2')).toEqual([]);
  });

  it('each candle is saved once, as the app first used it, also across a restart', () => {
    const { db, records } = rig();
    const list = sampleCandles();
    records.candles('MADEUP', list.slice(0, 10));
    const changed = list.slice(0, 12).map((c, i) => (i === 5 ? { ...c, close: c.close + 100 } : c));
    records.candles('MADEUP', changed);
    expect(db.candles('MADEUP')).toEqual(list.slice(0, 12));
    expect(db.candles('OTHER')).toEqual([]);
    const save = vi.spyOn(db, 'saveCandles');
    rig(db).records.candles('MADEUP', changed);
    expect(save).not.toHaveBeenCalled();
    rig(db).records.candles('MADEUP', list.slice(0, 13));
    expect(save).toHaveBeenCalledTimes(1);
    expect(db.candles('MADEUP')).toHaveLength(13);
  });

  it('a record that cannot be saved never stops the app, and is logged once', () => {
    const lines: string[] = [];
    const spy = vi.spyOn(process.stdout, 'write').mockImplementation((x) => (lines.push(String(x)), true));
    const broken = (): never => {
      throw new Error('made-up disk fault');
    };
    const store: RecordStore = { getKv: broken, setKv: broken, saveCandles: broken, lastCandle: broken, addMark: broken, addGap: broken };
    const records = new Records({ store, holidays: HOLIDAYS, say: broken });
    records.started(at('11:00'), 'PAPER');
    records.second(at('11:01'), 'PAPER', broken);
    records.second(at('13:00'), 'PAPER', broken);
    records.candles('MADEUP', sampleCandles());
    spy.mockRestore();
    expect(lines.filter((l) => l.includes('records:'))).toHaveLength(1);
  });
});

describe('D54 on PAPER with live prices', () => {
  const closers: (() => Promise<void>)[] = [];
  afterEach(async () => {
    for (const c of closers.splice(0)) await c();
  });

  it('a PAPER session leaves its candles, the open result each minute and the pause behind', async () => {
    const p = await paperServer({ at: '13:30' });
    closers.push(p.close);
    await p.rt.switchMode('PAPER');
    await p.zerodhaLogin();
    await p.step();
    await vi.waitFor(() => expect(p.kite.subscribed.get(111)).toBe('full'));
    expect(p.db.candles('MADEUP')).toEqual([]);
    await p.candleCloses('13:45');
    await vi.waitFor(() => expect(p.rt.state().open[0]).toMatchObject({ state: 'OPEN', symbol: 'MADEUP' }), { timeout: 5000 });
    // Every candle the signal was worked out from, exactly as Kite gave it.
    const used = sampleCandles().filter((c) => c.ts < fromIst(DAY, '13:45'));
    expect(p.db.candles('MADEUP')).toEqual(used);
    // The test's clock jumped from 13:30 to 13:45, which is what a sleeping computer looks like.
    expect(p.db.gaps()).toMatchObject([{ mode: 'PAPER', kind: 'ASLEEP' }]);
    expect(p.rt.state().feed.map((e) => e.text)).toContain(`This computer was asleep, or the app was paused, from 13:30 to 13:45. ${TAIL}`);
    // Into the next minute, without a pause long enough to count.
    p.advance(45_000);
    await p.step();
    const [open] = p.rt.state().open;
    const marks = p.db.marks(open!.id);
    expect(marks.length).toBeGreaterThan(0);
    expect(marks.at(-1)).toMatchObject({ last: open!.last, net: open!.net });
    expect(p.db.gaps()).toHaveLength(1);
    expect(p.kite.writes()).toEqual([]);
  }, 30_000);
});
