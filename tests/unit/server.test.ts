import { randomBytes } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { dayStatus, fromIst } from '../../core/time.ts';
import { buildApp, csvCell } from '../../server/app.ts';
import { checkHolidays, loadHolidays, loadTuned } from '../../server/config.ts';
import { Db } from '../../server/db.ts';
import { readEnv } from '../../server/env.ts';
import { hideInLogs, log, maskId, scrub } from '../../server/log.ts';
import { Runtime } from '../../server/runtime.ts';
import { TEST_PASSWORD, testEnv, testServer } from '../fixtures/server.ts';

type Server = Awaited<ReturnType<typeof testServer>>;
const tunedFile = loadTuned() as { about: string[]; signal: object; paper: object };
const servers: Server[] = [];
const start = async (...a: Parameters<typeof testServer>): Promise<Server> => {
  const s = await testServer(...a);
  servers.push(s);
  return s;
};
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close();
});
const played = (s: Server) => vi.waitFor(() => expect(s.rt.state().replay).toMatchObject({ index: 75, running: false }), { timeout: 15_000, interval: 20 });

describe('S5 owner login', () => {
  it('every API route except login refuses a request without a session', async () => {
    const { app, routes } = await start();
    const api = routes.filter((r) => r.url.startsWith('/api') && r.method !== 'HEAD');
    expect(api.length).toBeGreaterThanOrEqual(12);
    for (const r of api) {
      if (r.url === '/api/login') continue;
      const res = await app.inject({ method: r.method as 'GET', url: r.url, ...(r.method === 'GET' ? {} : { payload: {} }) });
      expect([r.method, r.url, res.statusCode]).toEqual([r.method, r.url, 401]);
    }
  });
  it('sets an httpOnly, Secure, SameSite=Strict cookie, and stores only its hash', async () => {
    const { app, db } = await start();
    const res = await app.inject({ method: 'POST', url: '/api/login', payload: { password: TEST_PASSWORD } });
    expect(res.cookies[0]).toMatchObject({ name: 'tp_session', httpOnly: true, secure: true, sameSite: 'Strict', path: '/' });
    expect(db.hasSession(res.cookies[0]!.value, Date.now())).toBe(false);
  });
  it('allows 5 attempts a minute, right or wrong', async () => {
    const { app } = await start();
    const attempt = (password: string) => app.inject({ method: 'POST', url: '/api/login', payload: { password } });
    for (let i = 0; i < 5; i++) expect((await attempt('wrong')).statusCode).toBe(401);
    const sixth = await attempt(TEST_PASSWORD);
    expect(sixth.statusCode).toBe(429);
    expect(sixth.json()).toEqual({ error: 'Too many attempts. Wait one minute, then try again.' });
  });
  it('logout ends the session on the server', async () => {
    const { app, login } = await start();
    const cookie = await login();
    expect((await app.inject({ url: '/api/state', headers: { cookie } })).statusCode).toBe(200);
    await app.inject({ method: 'POST', url: '/api/logout', headers: { cookie } });
    expect((await app.inject({ url: '/api/state', headers: { cookie } })).statusCode).toBe(401);
  });
  it('refuses a change that comes from another site', async () => {
    const { app, login } = await start();
    const res = await app.inject({ method: 'POST', url: '/api/kill', headers: { cookie: await login(), origin: 'https://evil.example' }, payload: { on: true } });
    expect(res.statusCode).toBe(403);
  });
  it('does not start without its keys, and never points Kite addresses at another machine', () => {
    expect(() => readEnv({})).toThrow(/OWNER_PASSWORD_HASH.*\n.*SESSION_SECRET.*\n.*DATA_KEY/);
    expect(() => testEnv({ KITE_API_ROOT: 'https://evil.example' })).toThrow(/KITE_API_ROOT may only point at this machine/);
  });
});

describe('S6 the client is never trusted', () => {
  it('refuses LIVE, and refuses PAPER while the charges file is empty', async () => {
    const { app, login, rt } = await start();
    const headers = { cookie: await login() };
    for (const mode of ['LIVE', 'PAPER', 'nonsense', '']) {
      const res = await app.inject({ method: 'POST', url: '/api/mode', headers, payload: { mode, qty: 1000, price: 1 } });
      expect(res.statusCode).toBe(409);
      expect(res.json().ok).toBe(false);
    }
    expect(rt.currentMode().mode).toBe('REPLAY');
  });
  it('checks each setting on the server and keeps the old value on an error', async () => {
    const { app, login } = await start();
    const headers = { cookie: await login() };
    const put = (section: string, values: unknown) => app.inject({ method: 'PUT', url: '/api/settings', headers, payload: { section, values } });
    const before = (await app.inject({ url: '/api/settings', headers })).json();
    expect(before.live.capital_rupees).toBeNull();
    const cases: [string, unknown, string][] = [
      ['paper', { ...before.paper, risk_per_trade_pct: -1 }, 'risk_per_trade_pct'],
      ['paper', { ...before.paper, max_trades_per_day: 2.5 }, 'max_trades_per_day'],
      ['paper', { ...before.paper, capital_rupees: '200000' }, 'capital_rupees'],
      ['signal', { ...before.signal, entry_to: '15:10' }, 'entry_to'],
      ['signal', { ...before.signal, ema_fast: 30 }, 'ema_fast'],
      ['watchlist', { indices: ['NIFTY'], stocks: Array.from({ length: 51 }, (_, i) => `S${i}`) }, 'stocks'],
      ['watchlist', { indices: ['GOLD'], stocks: [] }, 'indices'],
      ['ai', { enabled: true, model: '' }, 'model'],
      ['square_off', { at: '18:00' }, 'section'],
      ['__proto__', {}, 'section'],
    ];
    for (const [section, values, field] of cases) {
      const res = await put(section, values);
      expect([section, field, res.statusCode]).toEqual([section, field, 400]);
      expect(Object.keys(res.json().errors)).toContain(field);
    }
    expect((await app.inject({ url: '/api/settings', headers })).json()).toEqual(before);
    const ok = await put('paper', { ...before.paper, max_trades_per_day: 3, extra: 'dropped' });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().settings.paper).toEqual({ ...before.paper, max_trades_per_day: 3 });
  });
});

describe('D55 two sets of strategy values', () => {
  const open = async (...a: Parameters<typeof start>) => {
    const s = await start(...a);
    const headers = { cookie: await s.login() };
    return {
      ...s,
      get: async (url: string) => (await s.app.inject({ url, headers })).json(),
      use: (payload: object) => s.app.inject({ method: 'POST', url: '/api/settings/strategy', headers, payload }),
      put: (section: string, values: unknown) => s.app.inject({ method: 'PUT', url: '/api/settings', headers, payload: { section, values } }),
    };
  };
  it('both sets in config/ pass the checks, and the app starts on the default one', async () => {
    const { get } = await open();
    const [sets, now] = [await get('/api/settings/strategy'), await get('/api/settings')];
    expect(sets.default.signal).toEqual(now.signal);
    expect(now.paper).toMatchObject(sets.default.paper);
    expect(sets.tuned.signal).toMatchObject({ ema_fast: 15, ema_slow: 40, entry_to: '11:00' });
    expect(sets.tuned.paper).toEqual({ stop_loss_pct_options: 60, target_pct_options: 300 });
  });
  it('changes only the entry rules and the PAPER option limits, and Default brings its values back', async () => {
    const { get, use, put, rt } = await open();
    await put('paper', { ...rt.getSettings().paper, max_daily_loss_pct: 8, max_open_positions: 4 });
    const before = structuredClone(rt.getSettings());
    const sets = await get('/api/settings/strategy');
    // S6: values sent along with a set's name are ignored.
    expect((await use({ use: 'tuned', values: { signal: { ema_fast: 2 } } })).statusCode).toBe(200);
    expect(rt.getSettings()).toEqual({ ...before, signal: sets.tuned.signal, paper: { ...before.paper, ...sets.tuned.paper } });
    expect(await get('/api/settings')).toEqual(rt.settingsPage());
    expect(rt.settingsPage()).toMatchObject(rt.getSettings());
    expect(JSON.stringify(await get('/api/state'))).toContain('The owner switched to the tuned strategy values');
    expect((await use({ use: 'default' })).statusCode).toBe(200);
    expect(rt.getSettings()).toEqual(before);
    expect((await get('/api/settings/strategy')).tuned).toEqual(sets.tuned);
  });
  it('Undo puts own values back in one step, and a wrong value changes nothing', async () => {
    const { use, put, rt } = await open();
    await put('signal', { ...rt.getSettings().signal, ema_fast: 7 });
    const own = structuredClone(rt.getSettings());
    await use({ use: 'default' });
    expect(rt.getSettings().signal.ema_fast).toBe(9);
    const bad = await use({ use: 'own', values: { signal: own.signal, paper: { stop_loss_pct_options: 95, target_pct_options: 50 } } });
    expect([bad.statusCode, Object.keys(bad.json().errors)]).toEqual([400, ['stop_loss_pct_options']]);
    expect(rt.getSettings().signal.ema_fast).toBe(9);
    expect((await use({ use: 'own', values: { signal: own.signal, paper: own.paper } })).statusCode).toBe(200);
    expect(rt.getSettings()).toEqual(own);
    for (const payload of [{}, { use: 'best' }, { use: 'own' }, { use: '__proto__' }]) expect((await use(payload)).statusCode).toBe(400);
    expect(rt.getSettings()).toEqual(own);
  });
  it('D59: while the daily switch is on its values are locked, other PAPER limits are not, and nobody can set it by hand', async () => {
    const { get, use, put, rt } = await open();
    expect((await use({ use: 'switch' })).json().settings.strategy).toEqual({ switchDaily: true, named: ['shraddha-1', 'shraddha-2', 'shraddha-3'] });
    expect((await put('strategy', { switchDaily: false })).statusCode).toBe(400);
    const { paper, signal } = rt.getSettings();
    await put('paper', { ...paper, max_trades_per_day: 3 });
    // Values read before the switch and saved after it are still one of the two sets.
    await put('paper', { ...rt.getSettings().paper, stop_loss_pct_options: 25, target_pct_options: 50 });
    await put('signal', signal);
    expect(rt.getSettings()).toMatchObject({ strategy: { switchDaily: true }, paper: { max_trades_per_day: 3 } });
    const on = structuredClone(rt.getSettings());
    // What happened on 28 Dec: the default values with 11:00 typed as the last entry.
    const { default: byDefault } = await get('/api/settings/strategy');
    const refused = await put('signal', { ...byDefault.signal, entry_to: '11:00' });
    expect(refused.statusCode).toBe(400);
    expect(refused.json().errors).not.toEqual({});
    const typed = await put('paper', { ...on.paper, max_trades_per_day: 4, stop_loss_pct_options: 33 });
    expect([typed.statusCode, Object.keys(typed.json().errors)]).toEqual([400, ['stop_loss_pct_options']]);
    expect(rt.getSettings()).toEqual(on);
    await use({ use: 'default' });
    expect((await put('signal', { ...byDefault.signal, ema_fast: 7 })).statusCode).toBe(200);
    expect(rt.getSettings()).toMatchObject({ strategy: { switchDaily: false }, signal: { ema_fast: 7 } });
  });
  it('a broken tuned file is left out whole, and the default set still works', async () => {
    for (const tuned of [null, 'text', {}, { ...tunedFile, about: [] }, { ...tunedFile, signal: { ...tunedFile.signal, entry_to: '15:30' } }, { ...tunedFile, paper: {} }]) {
      const { get, use } = await open({ tuned });
      expect((await get('/api/settings/strategy')).tuned).toBeNull();
      for (const it of ['tuned', 'switch']) expect((await use({ use: it })).statusCode).toBe(400);
      expect((await use({ use: 'default' })).statusCode).toBe(200);
    }
  });
});

describe('S2 and S8 answers', () => {
  it('no answer holds a secret, and REPLAY is labelled as made-up', async () => {
    const env = Object.fromEntries(['KITE_API_KEY', 'KITE_API_SECRET', 'ANTHROPIC_API_KEY'].map((name) => [name, randomBytes(12).toString('hex')]));
    const s = await start({ env });
    const headers = { cookie: await s.login() };
    await s.app.inject({ method: 'POST', url: '/api/mode', headers, payload: { mode: 'REPLAY' } });
    await played(s);
    const secrets = [...Object.values(env), s.rt.env.passwordHash, s.rt.env.sessionSecret, s.rt.env.dataKey.toString('base64')];
    for (const url of ['/api/state', '/api/journal', '/api/journal.csv', '/api/results', '/api/connect', '/api/settings', '/api/settings/strategy']) {
      const res = await s.app.inject({ url, headers });
      expect([url, res.statusCode]).toEqual([url, 200]);
      for (const v of secrets) expect(res.body).not.toContain(v);
    }
    expect((await s.app.inject({ url: '/api/state', headers })).json().label).toBe('Made-up sample data');
    expect((await s.app.inject({ url: '/api/journal.csv', headers })).body).toContain('Made-up sample data');
  }, 20_000);
  it('CSV cells cannot run as formulas', () => {
    expect(csvCell('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`);
    expect(csvCell('+1')).toBe("'+1");
    expect(csvCell(-12.5)).toBe('-12.5');
    expect(csvCell(null)).toBe('');
  });
});

describe('REPLAY through the server', () => {
  it('plays all days, filters the journal, and a second play gives the same result', async () => {
    const s = await start();
    const headers = { cookie: await s.login() };
    const play = async () => {
      await s.app.inject({ method: 'POST', url: '/api/mode', headers, payload: { mode: 'REPLAY' } });
      await played(s);
      return s.rt.state();
    };
    const first = await play();
    expect(first.numbers).toMatchObject({ trades: 3, wins: 1, losses: 2 });
    expect(first.closed).toHaveLength(3);
    expect(first.numbers.balance).toBe(20_000_000 + first.closed.reduce((n, p) => n + p.net, 0));
    const second = await play();
    expect(second.numbers).toEqual(first.numbers);
    const day = (await s.app.inject({ url: '/api/journal?day=2026-12-22', headers })).json();
    expect(day.rows.length).toBeGreaterThan(0);
    expect(new Set(day.rows.map((r: { day: string }) => r.day))).toEqual(new Set(['2026-12-22']));
    expect((await s.app.inject({ url: '/api/journal?instrument=OTHER', headers })).json().rows).toEqual([]);
    expect(s.rt.results().replay).toMatchObject({ trades: 3, sessions: 2 });
    expect(s.rt.results().paper.trades).toBe(0);
  }, 20_000);
  it('goes on by itself after a restart in the middle', async () => {
    const file = join(mkdtempSync(join(tmpdir(), 'tp-')), 't.db');
    const a = await testServer({ db: new Db(file), env: { REPLAY_STEP_MS: '5' } });
    await a.rt.switchMode('REPLAY');
    await vi.waitFor(() => expect(a.rt.state().replay!.index).toBeGreaterThan(30), { timeout: 10_000, interval: 5 });
    await a.close();
    const stoppedAt = a.rt.state().replay!.index;
    expect(stoppedAt).toBeLessThan(75);
    a.db.close();
    const b = await start({ db: new Db(file) });
    await played(b);
    expect(b.rt.state().numbers).toMatchObject({ trades: 3, wins: 1, losses: 2 });
  }, 20_000);
  it('the kill switch works through the API, shows a banner, and blocks new trades', async () => {
    const s = await start();
    const headers = { cookie: await s.login() };
    const kill = (on: unknown) => s.app.inject({ method: 'POST', url: '/api/kill', headers, payload: { on } });
    expect((await kill('yes')).statusCode).toBe(400);
    expect((await kill(true)).statusCode).toBe(200);
    expect(s.rt.state().conditions.map((c) => c.id)).toContain('KILL_ON');
    await s.rt.switchMode('REPLAY');
    await played(s);
    expect(s.rt.state().numbers.trades).toBe(0);
    expect(s.db.journal({ mode: 'REPLAY' }).filter((r) => r.kind === 'SKIPPED').map((r) => r.code)).toEqual(['G1', 'G1', 'G1']);
    await kill(false);
    expect(s.rt.state().kill.on).toBe(false);
  }, 20_000);
});

describe('page updates', () => {
  it('a page that stays open never gets more updates a second than one that was just opened', async () => {
    const rt = new Runtime({ env: testEnv(), db: new Db(':memory:'), ai: null });
    const app = await buildApp(rt, { beatMs: 300 });
    const login = await app.inject({ method: 'POST', url: '/api/login', payload: { password: TEST_PASSWORD } });
    await app.ready();
    const ws = await app.injectWS('/api/ws', { headers: { cookie: `tp_session=${login.cookies.find((c) => c.name === 'tp_session')!.value}` } });
    let got = 0;
    ws.on('message', () => (got += 1));
    // Prices change all the time.
    const prices = setInterval(() => (rt as unknown as { changed: () => void }).changed(), 10);
    await new Promise((r) => setTimeout(r, 3000));
    clearInterval(prices);
    ws.terminate();
    await app.close();
    // 4 a second for changes and 3 for the beat. Before the fix every beat added 4 more, over 60 in this time.
    expect(got).toBeGreaterThan(8);
    expect(got).toBeLessThan(25);
  });
});

describe('S7 logs', () => {
  it('hide registered secrets, tokens in text and the user ID', () => {
    hideInLogs('s3cret/value+1');
    const lines: string[] = [];
    const spy = vi.spyOn(process.stdout, 'write').mockImplementation((x) => (lines.push(String(x)), true));
    log('test', 'failed for s3cret/value+1 and s3cret%2Fvalue%2B1', new Error('GET /x?api_key=abc123&access_token=tok999 Authorization: token abc123:tok999 "request_token":"rrr111" user_id=AB1234'));
    spy.mockRestore();
    for (const bad of ['s3cret', 'abc123', 'tok999', 'rrr111', 'AB1234']) expect(lines.join('')).not.toContain(bad);
    expect(lines.join('')).toContain('[hidden]');
    expect(maskId('AB1234')).toBe('****34');
    expect(scrub('plain text stays')).toBe('plain text stays');
  });
});

describe('U8 holidays file', () => {
  it('one bad date makes the whole file unknown', () => {
    const good = { verified_on: '2026-12-01', covers_from: '2026-12-01', covers_to: '2027-12-31', holidays: [{ date: '2027-01-26', name: 'Republic Day' }] };
    expect(checkHolidays(good).holidays).toHaveLength(1);
    expect(checkHolidays({ ...good, holidays: [{ date: '26-01-2027', name: 'x' }] }).verified_on).toBeNull();
  });
  it('config/holidays.json is readable: the 10 weekday holidays of 2027 are closed, and days outside it are unknown', () => {
    const f = loadHolidays();
    expect(f.holidays).toHaveLength(10);
    for (const h of f.holidays) expect(dayStatus(fromIst(h.date, '10:00'), f).kind, h.date).toBe('CLOSED');
    // A holiday on a weekend would mean a wrong date.
    for (const h of f.holidays) expect([0, 6], h.date).not.toContain(new Date(`${h.date}T00:00:00Z`).getUTCDay());
    expect(dayStatus(fromIst('2027-01-01', '10:00'), f).kind).toBe('TRADING');
    expect(dayStatus(fromIst('2026-12-31', '10:00'), f).kind).toBe('TRADING');
    expect(dayStatus(fromIst('2026-12-24', '10:00'), f).kind).toBe('UNKNOWN');
    expect(dayStatus(fromIst('2028-01-03', '10:00'), f).kind).toBe('UNKNOWN');
  });
  it('an empty file makes every weekday unknown', async () => {
    const s = await start({ now: () => fromIst('2026-12-28', '10:00') });
    expect(s.rt.connect().holidays.ok).toBe(false);
    expect(s.rt.connect().charges.ok).toBe(false);
  });
});

it('a settings change is written down with the old and the new value, but never the server address', async () => {
  const s = await testServer();
  try {
    const { paper, watchlist } = s.rt.getSettings();
    s.rt.changeSetting('paper', { ...paper, max_open_positions: 4, max_daily_loss_pct: 8 });
    s.rt.changeSetting('watchlist', { indices: ['BANKNIFTY'], stocks: ['INFY'] });
    s.rt.changeSetting('watchlist', { indices: ['BANKNIFTY'], stocks: ['INFY'] });
    s.rt.changeSetting('server', { static_ip: '203.0.113.7' });
    s.rt.changeStrategy('tuned', null);
    const said = s.db.events('REPLAY', 5).map((e) => e.text);
    expect(watchlist.indices).toEqual(['NIFTY']);
    expect(said[4]).toBe('The owner saved the paper settings. PAPER: Daily loss limit (% of capital) 4 to 8. PAPER: Open positions at once 2 to 4');
    expect(said[3]).toBe('The owner saved the watchlist settings. Watchlist: added BANKNIFTY, INFY. Watchlist: removed NIFTY');
    expect(said[2]).toBe('The owner saved the watchlist settings. Nothing is different');
    expect(said[1]).toBe('The owner saved the server settings. Static IP address');
    expect(said[0]).toContain('Slow EMA (candles) 21 to 40');
  } finally {
    await s.close();
  }
});
