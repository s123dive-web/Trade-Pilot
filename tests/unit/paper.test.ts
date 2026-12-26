// O1 item 4: PAPER on a mock Kite server. All prices are made-up.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fromIst, istDateTime } from '../../core/time.ts';
import { paperServer } from '../fixtures/paper.ts';

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const c of closers.splice(0)) await c();
});
const paper = async (o: Parameters<typeof paperServer>[0]) => {
  const p = await paperServer(o);
  closers.push(p.close);
  return p;
};

describe('PAPER on live prices', () => {
  it('O1.4: a full session on live prices, one trade, closed at 15:10, and no order request ever reaches Kite', async () => {
    const lines: string[] = [];
    const spy = vi.spyOn(process.stdout, 'write').mockImplementation((x) => (lines.push(String(x)), true));
    const p = await paper({ at: '09:00' });
    expect(await p.rt.switchMode('PAPER')).toEqual({ ok: true });
    expect(p.rt.state().conditions.map((c) => c.id)).toEqual(['NEEDS_LOGIN', 'MARKET_CLOSED']);
    await p.zerodhaLogin();
    await p.step();
    await vi.waitFor(() => expect(p.kite.subscribed.get(111)).toBe('full'));
    for (let i = 1; i <= 25; i++) {
      const close = fromIst('2026-12-22', '09:15') + i * 900_000;
      if (i === 24) {
        // 15:10 falls inside this candle.
        p.setTime('15:10');
        await p.step();
        await vi.waitFor(() => expect(p.rt.state().closed).toHaveLength(1), { timeout: 5000 });
      }
      p.advance(close + 5000 - p.now());
      await p.step();
      const wantOpen = i >= 18 && i < 24;
      if (wantOpen) await vi.waitFor(() => expect(p.rt.state().open).toMatchObject([{ state: 'OPEN', symbol: 'MADEUP' }]), { timeout: 5000 });
    }
    const s = p.rt.state();
    expect(s.label).toBe('Paper results, not real');
    expect(s.closed).toMatchObject([{ direction: 'LONG', side: 'BUY', why: 'TIME' }]);
    const rows = p.db.journal({ mode: 'PAPER' });
    expect(rows.map((r) => [r.kind, r.signal, istDateTime(r.ts).slice(11)]).reverse()).toEqual([['TAKEN', 'LONG', '13:45'], ['EXITED', 'LONG', '15:10']]);
    expect(p.db.livePositions('PAPER')).toEqual([]);
    expect(p.rt.results().paper).toMatchObject({ trades: 1, sessions: 1 });
    // The proof: only logins and reads.
    expect(p.kite.writes()).toEqual([]);
    expect(new Set(p.kite.requests.map((r) => `${r.method} ${r.path.replace(/\d+/, 'N')}`))).toEqual(
      new Set(['GET /connect/login', 'POST /session/token', 'GET /instruments/NSE', 'GET /instruments/historical/N/15minute']),
    );
    // S7 on everything this session logged.
    spy.mockRestore();
    for (const secret of [...p.kite.accessTokens, p.kite.apiKey, p.kite.apiSecret, p.kite.userId]) expect(lines.join('')).not.toContain(secret);
  }, 60_000);

  it('an index LONG buys the nearest-strike CE that does not expire today, with the lot size from the list', async () => {
    const p = await paper({ at: '13:44', watch: { indices: ['NIFTY'], stocks: [] } });
    await p.rt.switchMode('PAPER');
    await p.zerodhaLogin();
    await p.step();
    await vi.waitFor(() => expect(p.kite.subscribed.get(256265)).toBe('full'));
    p.setTime('13:45');
    p.advance(5000);
    await p.step();
    await vi.waitFor(() => expect(p.rt.state().open[0]).toMatchObject({ state: 'OPEN', side: 'BUY', qty: 65, entry: 15000 }), { timeout: 8000 });
    const [pos] = p.db.positions('PAPER');
    expect(pos!.instrument).toMatchObject({ expiry: '2026-12-29', optionType: 'CE', lotSize: 65, exchange: 'NFO' });
    expect(p.kite.writes()).toEqual([]);
    expect(await p.rt.switchMode('REPLAY')).toMatchObject({ ok: false });
    expect(await p.rt.kiteLogout()).toMatchObject({ ok: false });
    await p.rt.setKill(true);
    await vi.waitFor(() => expect(p.rt.state().closed).toMatchObject([{ why: 'KILL' }]), { timeout: 5000 });
  }, 30_000);

  it('a candle that does not arrive within a minute gives no signal and shows why; the next good one clears it', async () => {
    const p = await paper({ at: '13:44' });
    await p.rt.switchMode('PAPER');
    await p.zerodhaLogin();
    await p.step();
    p.kite.state.trouble = { status: 503, error_type: 'NetworkException' };
    p.setTime('13:45');
    p.advance(5000);
    await p.step();
    expect(p.rt.state().conditions).toEqual([]);
    p.advance(60_000);
    await p.step();
    expect(p.rt.state().conditions).toMatchObject([{ id: 'INSTRUMENT_STOPPED', next: expect.stringContaining('13:30 candle did not arrive in time') }]);
    p.kite.state.trouble = null;
    p.setTime('14:00');
    p.advance(5000);
    await p.step();
    expect(p.rt.state().conditions).toEqual([]);
    expect(p.db.journal({ mode: 'PAPER' })).toEqual([]);
  }, 20_000);

  it('a restart does not act twice on the same candle, and protects the open trade', async () => {
    const p = await paper({ at: '13:44' });
    await p.rt.switchMode('PAPER');
    await p.zerodhaLogin();
    await p.step();
    await vi.waitFor(() => expect(p.kite.subscribed.get(111)).toBe('full'));
    p.setTime('13:45');
    p.advance(5000);
    await p.step();
    await vi.waitFor(() => expect(p.rt.state().open[0]).toMatchObject({ state: 'OPEN' }), { timeout: 5000 });
    const again = await paper({ at: '13:45', db: p.db, kite: p.kite });
    again.advance(20_000);
    await again.step();
    await again.step();
    expect(again.db.journal({ mode: 'PAPER' }).filter((r) => r.kind === 'TAKEN' || r.kind === 'SKIPPED')).toHaveLength(1);
    expect(again.db.loadSimOrders('PAPER').filter((o) => o.status === 'TRIGGER_PENDING')).toHaveLength(1);
  }, 30_000);

  it('stale prices and unknown instruments are shown, and a dead login asks for a new one', async () => {
    const p = await paper({ at: '10:01', watch: { indices: [], stocks: ['MADEUP', 'GONE', 'NOTICK'] } });
    await p.rt.switchMode('PAPER');
    await p.zerodhaLogin();
    await p.step();
    await p.step();
    const ids = () => p.rt.state().conditions.map((c) => c.id);
    expect(ids()).toEqual(['INSTRUMENT_STOPPED']);
    const { stopped } = p.rt.connect().feed;
    expect(stopped).toEqual(expect.arrayContaining([expect.stringContaining('GONE is not in'), expect.stringContaining('Tick size for NOTICK')]));
    p.live.on = false;
    await new Promise((r) => setTimeout(r, 50));
    p.advance(11_000);
    expect(ids()).toContain('DATA_STALE');
    p.kite.accessTokens.clear();
    p.kite.drop();
    await vi.waitFor(() => expect(ids()).toContain('NEEDS_LOGIN'), { timeout: 5000 });
    expect(p.db.getKv('kite-session')).toBeNull();
  }, 20_000);

  it('U8: holidays, weekends and unknown days never connect or trade', async () => {
    for (const [day, id] of [['2026-12-25', 'MARKET_CLOSED'], ['2026-12-26', 'MARKET_CLOSED'], ['2027-01-04', 'DAY_UNKNOWN']] as const) {
      const p = await paper({ at: '10:01', day });
      await p.rt.switchMode('PAPER');
      await p.zerodhaLogin();
      await p.step();
      expect(p.rt.state().conditions.map((c) => c.id)).toEqual([id]);
      expect(p.kite.sockets()).toBe(0);
    }
  }, 20_000);

  it('L5: the address check compares the server address with the recorded one', async () => {
    const p = await paper({ at: '10:01' });
    expect(p.rt.connect().staticIp.ok).toBeNull();
    expect(await p.rt.checkIp()).toEqual({ ok: true });
    p.rt.changeSetting('server', { static_ip: '203.0.113.8' });
    expect(p.rt.connect().staticIp.ok).toBe(false);
    p.rt.changeSetting('server', { static_ip: '203.0.113.7' });
    expect(p.rt.connect().staticIp.ok).toBe(true);
  });
});
