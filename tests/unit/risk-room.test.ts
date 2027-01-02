// O23, G12: room in the daily loss limit. All prices are made-up.
import { describe, expect, it } from 'vitest';
import { lossFloor, runGates, type GateInput } from '../../core/gates.ts';
import { rulesOf } from '../../core/live-gate.ts';
import { riskAtStop, riskRoom } from '../../core/risk-room.ts';
import { fromIst } from '../../core/time.ts';
import { Db } from '../../server/db.ts';
import { loadSettings } from '../../server/settings.ts';
import { candlesToSignal, paperRig, replayRig, STOCK, STOCK_WATCH } from '../fixtures/harness.ts';
import { closedPosition, liveServer } from '../fixtures/live.ts';
import { closers, inTrade, start } from '../fixtures/live-steps.ts';
import { key3, strategy } from '../fixtures/load.ts';
import { testServer } from '../fixtures/server.ts';

const PRICE = 152_000;
const now = fromIst('2026-12-23', '10:00');
const clean: GateInput = {
  mode: 'PAPER', now, kind: 'STOCK', direction: 'LONG', killOn: false, sessionValid: true, dayStatus: { kind: 'TRADING' }, dayPnl: 0, capitalPaise: 20_000_000, maxDailyLossPct: 4, dayLossBreached: false, longLoss: null,
  tradesToday: 0, maxTradesPerDay: 4, openPositions: 0, maxOpenPositions: 2, busyOnUnderlying: false, sameWayIndices: [], lastExitOnUnderlying: null, quote: { bid: 100_000, ask: 100_000, ltp: 100_000, ts: now },
  qty: 10, targetProfit: 15_000, estimatedCharges: 5_000, signalCloseTs: now, entryFrom: '09:45', entryTo: '14:45', squareOff: '15:10', marginAvailable: 1e9, orderValue: 1, name: 'MADEUP', circuit: { upper: 110_000, lower: 90_000, ts: now },
};
const last = (o: Partial<GateInput>) => runGates({ ...clean, ...o }, strategy.gates);

describe('O23 risk-room cases of answer key 3', () => {
  it.each(key3.risk_room_cases)('$id', (c) => {
    const limit = -lossFloor(c.capital_paise, c.max_daily_loss_pct);
    const openRisk = c.open_positions.reduce((n, p) => n + riskAtStop({ side: p.side === 'LONG' ? 'BUY' : 'SELL', qty: p.qty, entryPaise: p.entry_paise, stopPaise: p.stop_paise }), 0);
    const r = riskRoom({ limit, realised: c.realised_net_today_paise, openRisk, thisRisk: c.this_trade_risk_paise });
    expect({ limit_paise: limit, open_risk_paise: openRisk, day_if_all_stop_paise: r.dayIfAllStop, pass: r.pass }).toEqual(c.expect);
    const gate = last({ capitalPaise: c.capital_paise, maxDailyLossPct: c.max_daily_loss_pct, riskRoom: { realised: c.realised_net_today_paise, openRisk, thisRisk: c.this_trade_risk_paise } });
    expect(gate.results.at(-1)).toMatchObject({ id: 'G12', pass: c.expect.pass });
  });
  it('there are seven of them', () => expect(key3.risk_room_cases).toHaveLength(7));
});

describe('G12', () => {
  const none = { realised: 0, openRisk: 0, thisRisk: 900_000 };
  it('the reason says the three amounts and the limit', () => {
    expect(last({ riskRoom: { realised: -100_000, openRisk: 300_000, thisRisk: 400_000 } }).failed!.detail).toBe(
      'closed trades today −₹1,000.00, open trades can lose ₹3,000.00 and this one ₹4,000.00 at their stop-losses. Together −₹8,000.00, which takes the day to the daily loss limit of ₹8,000.00');
  });
  it('is not checked when it is off, in REPLAY, and when the size is 0', () => {
    for (const o of [{}, { mode: 'REPLAY', riskRoom: none }, { qty: 0, riskRoom: none }] as const) expect(last(o).results.at(-1)).toMatchObject({ id: 'G12', pass: true, detail: expect.stringContaining('not checked') });
  });
});

describe('G12 on the PAPER rig', () => {
  const rig = async (o: Parameters<typeof paperRig>[0]) => {
    const r = paperRig(o);
    await r.tick(STOCK.id, PRICE, 5);
    await r.engine.onCandles(STOCK_WATCH, candlesToSignal(0));
    await r.tick(STOCK.id, PRICE, 5);
    expect(r.errors).toEqual([]);
    return r;
  };
  /** 32 shares risk about ₹365 at the stop-loss. The limit is ₹360. */
  const tight = { max_daily_loss_pct: 0.18 };
  it('on: a trade that could take the day to the limit is skipped, and the journal says why', async () => {
    const r = await rig({ riskRoom: true, limits: tight });
    expect(r.db.positions('PAPER')).toEqual([]);
    expect(r.db.journal({ mode: 'PAPER' })).toMatchObject([{ kind: 'SKIPPED', code: 'G12', reason: expect.stringContaining('daily loss limit of ₹360.00') }]);
  });
  it('off: the same trade opens', async () => {
    const r = await rig({ riskRoom: false, limits: tight });
    expect(r.db.positions('PAPER')).toMatchObject([{ state: 'OPEN' }]);
  });
  it('on, with enough room: the trade opens', async () => {
    expect((await rig({ riskRoom: true })).db.positions('PAPER')).toMatchObject([{ state: 'OPEN' }]);
  });
  it('trades closed today, open trades and an order that waits for its fill all count, whichever strategy made them', async () => {
    const other = { ...STOCK, id: 'NSE:OTHER', symbol: 'OTHER' };
    const of = (over: object) => closedPosition(1, '2026-12-22', { instrument: other, underlying: 'OTHER', stopPaise: 900, net: 0, closedAt: null, exitReason: null, ...over });
    const detail = async (over: object) => {
      const db = new Db(':memory:');
      db.savePosition(of(over));
      const r = await rig({ riskRoom: true, db, limits: tight });
      return r.db.journal({ mode: 'PAPER' }).find((x) => x.code === 'G12')?.reason;
    };
    expect(await detail({ state: 'CLOSED', net: -5_000 })).toContain('closed trades today −₹50.00, open trades can lose ₹0.00');
    expect(await detail({ state: 'OPEN', filledQty: 10, exitedQty: 0 })).toContain('open trades can lose ₹10.00');
    expect(await detail({ state: 'ENTRY_PENDING', plannedQty: 20, filledQty: 0, exitedQty: 0 })).toContain('open trades can lose ₹20.00');
  });
  it('REPLAY does not check it', async () => {
    const r = replayRig({ limits: tight });
    await r.playAll();
    expect(r.db.journal({ mode: 'REPLAY' }).flatMap((x) => x.gates?.filter((g) => g.id === 'G12') ?? [])).toSatisfy((list: { pass: boolean; detail: string }[]) => list.length > 0 && list.every((g) => g.pass && g.detail === 'not checked'));
  });
});

describe('the switch', () => {
  it('settings saved the old way load with it off', () => {
    const db = new Db(':memory:');
    const { riskRoom: _new, ...old } = loadSettings(db, { ...strategy });
    db.setKv('settings', { ...old, paper: { ...old.paper, capital_rupees: 123_456 } });
    expect(loadSettings(db, { ...strategy })).toMatchObject({ riskRoom: { enabled: false }, paper: { capital_rupees: 123_456 } });
  });
  it('is checked, saved and written in Activity; the rules text stays the same', async () => {
    const s = await testServer();
    closers.push(s.close);
    const rules = rulesOf(strategy.signal);
    expect(s.rt.changeSetting('riskRoom', { enabled: 'yes' }).errors).toEqual({ enabled: 'Choose on or off' });
    expect(s.rt.changeSetting('riskRoom', { enabled: true }).errors).toEqual({});
    expect(s.rt.getSettings().riskRoom).toEqual({ enabled: true });
    expect(s.db.events('REPLAY', 5)[0]!.text).toContain('Keep room in the daily loss limit off to on');
    expect(rulesOf(strategy.signal)).toBe(rules);
  });
  it('off is refused while LIVE is on, while a LIVE trade is open and after LIVE has traded today; on is always allowed', async () => {
    const s = await start();
    expect(s.rt.changeSetting('riskRoom', { enabled: true }).errors).toEqual({});
    expect(s.rt.changeSetting('riskRoom', { enabled: false }).errors).toEqual({ enabled: 'Cannot be turned off while LIVE is on' });
    await s.rt.switchMode('PAPER');
    expect(s.rt.changeSetting('riskRoom', { enabled: false }).errors).toEqual({});
    s.rt.changeSetting('riskRoom', { enabled: true });
    s.db.savePosition(closedPosition(1, '2026-12-22', { mode: 'LIVE', state: 'OPEN' }));
    expect(s.rt.changeSetting('riskRoom', { enabled: false }).errors).toEqual({ enabled: 'Cannot be turned off while a LIVE trade is open' });
    s.db.savePosition(closedPosition(1, '2026-12-22', { mode: 'LIVE' }));
    expect(s.rt.changeSetting('riskRoom', { enabled: false }).errors).toEqual({ enabled: 'Cannot be turned off today, because LIVE has traded today' });
  });
  it('LIVE: on, a trade with too little room sends no order', async () => {
    const s = await liveServer();
    closers.push(s.close);
    s.rt.changeSetting('live', { ...s.rt.getSettings().live, max_daily_loss_pct: 0.18 });
    s.rt.changeSetting('riskRoom', { enabled: true });
    expect(await s.goLive()).toEqual({ ok: true });
    await s.step();
    await s.candleCloses('13:45');
    await s.rt.settle();
    expect(s.db.journal({ mode: 'LIVE' }).map((r) => r.code)).toEqual(['G12']);
    expect(s.kite.state.orders).toEqual([]);
  });
  it('LIVE: on, with room, trades as before', async () => {
    const s = await inTrade();
    expect(s.db.livePositions('LIVE')).toHaveLength(1);
  });
});
