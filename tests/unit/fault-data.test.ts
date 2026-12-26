// P7 fault tests around prices and the server itself: dropped and silent lines, stale ticks, 429 on candles, a hard kill. All prices are made-up.
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AppState, ResultsPage } from '../../server/api-types.ts';
import { KiteTicker } from '../../brokers/kite/ticker.ts';
import { hashPassword } from '../../server/password.ts';
import { codes, conditions, inTrade, orders, signal, start, WAIT } from '../fixtures/live-steps.ts';
import { mockKite } from '../fixtures/mock-kite.ts';
import { TEST_PASSWORD, testServer } from '../fixtures/server.ts';

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('the price line', () => {
  it('drops with a LIVE trade open: the stop-loss order stays, prices come back by themselves, and the target still works', async () => {
    const s = await inTrade();
    s.kite.state.acceptSockets = false;
    s.kite.drop();
    await vi.waitFor(() => expect(s.rt.connect().feed.text).toContain('Connection lost'), WAIT);
    expect(orders(s)[1]).toBe('SL SELL 32 TRIGGER PENDING');
    s.kite.subscribed.clear();
    s.kite.state.acceptSockets = true;
    await vi.waitFor(() => expect(s.kite.subscribed.get(111)).toBe('full'), WAIT);
    s.live.price = 155000; // above the target
    await vi.waitFor(() => expect(s.rt.state().closed).toMatchObject([{ why: 'TARGET', qty: 32 }]), WAIT);
    expect(s.kite.orderCalls()).toEqual(['POST', 'POST', 'DELETE', 'POST']);
  }, 30_000);
  it('drops while the stop-loss order fills at Zerodha: the close is seen without any price', async () => {
    const s = await inTrade();
    s.kite.state.acceptSockets = false;
    s.kite.drop();
    s.live.price = 151000; // below the stop
    await vi.waitFor(() => expect(s.rt.state().closed).toMatchObject([{ why: 'STOP', qty: 32 }]), WAIT);
    expect(s.kite.orderCalls()).toEqual(['POST', 'POST']);
  }, 30_000);
  it('goes silent without closing: dropped after 10 quiet seconds and opened again', async () => {
    const k = await mockKite();
    k.accessTokens.add('good');
    const t = new KiteTicker({ url: `${k.env.KITE_WS_ROOT}?api_key=${k.apiKey}&access_token=good`, onTicks: () => undefined, onStatus: () => undefined, onRefused: () => undefined, onOrder: () => undefined });
    t.subscribe([111]);
    await vi.waitFor(() => expect(k.subscribed.get(111)).toBe('full'), WAIT);
    k.state.mute = true;
    k.subscribed.clear();
    await vi.waitFor(() => expect(k.subscribed.get(111)).toBe('full'), { timeout: 15_000, interval: 50 });
    t.stop();
    await k.close();
  }, 30_000);
});

describe('stale prices', () => {
  it('no price for a while before the signal: the LIVE trade is skipped at G9 and no order leaves', async () => {
    const s = await start();
    s.live.on = false;
    await pause(100);
    await signal(s);
    await vi.waitFor(() => expect(codes(s)).toEqual(['G9']), { timeout: 12_000 });
    expect(s.kite.orderCalls()).toEqual([]);
  }, 30_000);
  it('with a LIVE trade open: a warning shows, and 15:10 still closes it', async () => {
    const s = await inTrade();
    s.live.on = false;
    await pause(100);
    s.advance(11_000);
    expect(conditions(s)).toContain('DATA_STALE');
    s.setTime('15:10');
    await vi.waitFor(() => expect(s.rt.state().closed).toMatchObject([{ why: 'TIME', qty: 32 }]), WAIT);
  }, 30_000);
  it('429 on the candles: no signal from that candle, no order, and the reason is shown', async () => {
    const s = await start();
    s.kite.state.trouble = { status: 429, error_type: 'NetworkException' };
    await signal(s);
    expect(s.rt.connect().feed.stopped).toEqual([]);
    s.advance(61_000);
    await s.step();
    expect(s.rt.connect().feed.stopped).toEqual([expect.stringContaining('did not arrive in time')]);
    expect(s.kite.orderCalls()).toEqual([]);
  }, 30_000);
});

describe('the real server process', () => {
  const dirs: string[] = [];
  const running = new Set<ChildProcess>();
  afterEach(() => {
    for (const p of running) p.kill('SIGKILL');
    running.clear();
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });
  it('killed hard twice during a REPLAY: it goes on from where it was, with the same trades, and stops cleanly when asked', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tradepilot-test-'));
    dirs.push(dir);
    const free = createServer();
    await new Promise<void>((r) => free.listen(0, '127.0.0.1', r));
    const { port } = free.address() as AddressInfo;
    await new Promise((r) => free.close(r));
    const env = {
      PATH: process.env['PATH']!, OWNER_PASSWORD_HASH: hashPassword(TEST_PASSWORD), SESSION_SECRET: randomBytes(32).toString('hex'), DATA_KEY: randomBytes(32).toString('base64'),
      PORT: String(port), DATA_DIR: dir, REPLAY_STEP_MS: '40',
    };
    const at = `http://127.0.0.1:${port}`;
    const boot = async () => {
      const p = spawn(process.execPath, ['server/main.ts'], { env, stdio: 'ignore' });
      running.add(p);
      await vi.waitFor(async () => expect((await fetch(`${at}/api/state`)).status).toBe(401), { timeout: 10_000, interval: 50 });
      return p;
    };
    const end = async (p: ChildProcess, how: 'SIGKILL' | 'SIGTERM') => {
      const gone = new Promise<number | null>((r) => p.once('exit', (code) => r(code)));
      p.kill(how);
      running.delete(p);
      return gone;
    };
    let p = await boot();
    const said = await fetch(`${at}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: TEST_PASSWORD }) });
    const cookie = said.headers.getSetCookie()[0]!.split(';')[0]!;
    const read = async <T>(path: string) => (await (await fetch(at + path, { headers: { cookie } })).json()) as T;
    const reached = (n: number) => vi.waitFor(async () => expect((await read<AppState>('/api/state')).replay!.index).toBeGreaterThanOrEqual(n), { timeout: 15_000, interval: 10 });
    const play = await fetch(`${at}/api/mode`, { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ mode: 'REPLAY' }) });
    expect(play.status).toBe(200);
    for (const n of [20, 48]) {
      await reached(n);
      await end(p, 'SIGKILL');
      p = await boot();
      expect((await read<AppState>('/api/state')).replay!.index).toBeGreaterThanOrEqual(n);
    }
    await reached(75);

    const whole = await testServer();
    await whole.rt.switchMode('REPLAY');
    await vi.waitFor(() => expect(whole.rt.state().replay).toMatchObject({ index: 75, running: false }), { timeout: 15_000 });
    await vi.waitFor(async () => expect((await read<ResultsPage>('/api/results')).replay).toEqual(whole.rt.results().replay), WAIT);
    await whole.close();
    expect(await end(p, 'SIGTERM')).toBe(0);
  }, 60_000);
});
