// O19 and S12: alerts through the owner's own Telegram bot. Prices, token and chat ID are made-up.
import { execFile } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { scanText } from '../../scripts/secret-scan.ts';
import { alertText, closedText, MAX_ALERT, NEW_RULE, openedText, ruleHolds, stepRule, summaryText, type AlertRule } from '../../core/alerts.ts';
import { fromIst, MINUTE } from '../../core/time.ts';
import type { Mode } from '../../core/types.ts';
import type { Position } from '../../engine/types.ts';
import type { Condition, Settings } from '../../server/api-types.ts';
import { Alerts, CONDITION_ALERTS, MOST_A_DAY, type AlertDeps } from '../../server/alerts.ts';
import { Db } from '../../server/db.ts';
import { scrub } from '../../server/log.ts';
import { defaultSettings, loadSettings, saveSection } from '../../server/settings.ts';
import { key3, strategy } from '../fixtures/load.ts';
import { mockTelegram } from '../fixtures/mock-telegram.ts';
import { paperServer } from '../fixtures/paper.ts';
import { testServer } from '../fixtures/server.ts';

const DAY = '2026-12-22';
const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const c of closers.splice(0)) await c();
});
const telegram = async () => {
  const t = await mockTelegram();
  closers.push(t.close);
  return t;
};
type Telegram = Awaited<ReturnType<typeof telegram>>;

/** The class alone, on a hand-set clock. */
function rig(t: Telegram | null, o: { at?: string; db?: Db; alerts?: Partial<Settings['alerts']>; mode?: Mode } = {}) {
  const db = o.db ?? new Db(':memory:');
  const base = defaultSettings(strategy as never);
  const r = {
    db, now: fromIst(DAY, o.at ?? '10:00'), settings: { ...base, watchlist: { indices: ['NIFTY'], stocks: ['INFY'] }, alerts: { ...base.alerts, morning: false, summary: false, ...o.alerts } } as Settings,
    mode: (o.mode ?? 'PAPER') as Mode, conditions: [] as Condition[], trading: true, loggedIn: true, price: 10_000 as number | null, ref: 10_000 as number | null, said: [] as string[],
    alerts: null as unknown as Alerts,
    /** Moves the clock on and runs one second. */
    async tick(ms = 1000) {
      r.now += ms;
      r.alerts.second();
      await r.alerts.idle();
    },
    /** Sends everything that is due now. */
    async drain() {
      for (let i = 0; i < 400 && db.nextAlert(r.now); i++) await r.tick();
    },
  };
  const deps: AlertDeps = {
    db, now: () => r.now, steady: () => r.now, root: t?.root ?? 'http://127.0.0.1:1', token: t?.token ?? null, chatId: t?.chatId ?? null, settings: () => r.settings, mode: () => r.mode, conditions: () => r.conditions,
    tradingDay: () => r.trading, loggedIn: () => r.loggedIn, killed: () => false, strategies: () => ['Default', 'Shraddha 1'], price: () => r.price, ref: () => r.ref, say: (text) => void r.said.push(text), onChange: () => undefined,
  };
  r.alerts = new Alerts(deps);
  return r;
}
const condition = (id: Condition['id']): Condition => ({ id, tone: 'bad', title: `Title of ${id}`, next: 'Do this.' });
const trade = (o: Partial<Position> = {}): Position => ({
  id: 'p1', mode: 'LIVE', day: DAY, instrument: { id: '1', symbol: 'INFY', exchange: 'NSE', kind: 'STOCK', lot: 1, tick: 5 } as never, underlying: 'INFY', direction: 'LONG', side: 'BUY', state: 'OPEN', plannedQty: 10, filledQty: 10, exitedQty: 0,
  entryPaise: 150_000, exitPaise: null, stopPaise: 149_000, targetPaise: 152_000, stopPct: 0.75, targetPct: 1.5, createdAt: fromIst(DAY, '10:00'), openedAt: fromIst(DAY, '10:00') + 1500, closedAt: null, exitReason: null, gross: null, charges: null, net: null, ...o,
});

describe('O19 item 8: the words', () => {
  const at = fromIst(DAY, '10:05');
  it('a trade says what it is, and a PAPER text always ends with "paper, not real"', () => {
    const open = alertText('LIVE', at, openedText({ symbol: 'INFY', direction: 'SHORT', qty: 10, entry: 150_000, stop: 151_000, target: 148_000 }));
    expect(open).toBe('[LIVE] 10:05 IST Trade opened: INFY SHORT, 10 at ₹1,500.00. Stop-loss ₹1,510.00, target ₹1,480.00.');
    expect(alertText('PAPER', at, closedText({ symbol: 'INFY', direction: 'LONG', qty: 10, exit: 149_000, reason: 'STOP', net: null }))).toBe('[PAPER] 10:05 IST Trade closed: INFY LONG, 10 at ₹1,490.00, because the stop-loss was hit. paper, not real');
    const index = openedText({ symbol: 'NIFTY26DEC24000CE', direction: 'LONG', qty: 65, entry: 12_000, stop: 7_000, target: 17_000, byIndex: { name: 'NIFTY', stop: 2_395_000, target: 2_405_000 } });
    expect(index).toContain('Ends at NIFTY 23,950.00 (stop-loss) or 24,050.00 (target).');
  });
  it('is never longer than 300 characters, and a cut PAPER text keeps its ending', () => {
    const long = alertText('PAPER', at, 'x '.repeat(400));
    expect(long).toHaveLength(MAX_ALERT);
    expect(long.endsWith('… paper, not real')).toBe(true);
  });
  it('rupee results are in it only when the owner asked for them', () => {
    expect(summaryText({ nets: [5000, -3000, 100], amounts: false })).toBe('Day summary: 3 trades closed, 2 won, 1 lost.');
    expect(summaryText({ nets: [5000, -3000], amounts: true })).toBe('Day summary: 2 trades closed, 1 won, 1 lost. Net ₹20.00 after charges.');
    expect(closedText({ symbol: 'A', direction: 'LONG', qty: 1, exit: 100, reason: 'TARGET', net: -4250 })).toContain('Net −₹42.50 after charges.');
  });
});

describe('O19 item 7: the owner\'s own alerts', () => {
  it.each(key3.owner_alert_cases)('$id rings where the answer key says', ({ rule: k, steps, expect: want }) => {
    const hhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
    const rest = k.type === 'time' ? { type: k.type, at: hhmm(k.at_minute!) } : k.type === 'pct_move' ? { type: k.type, name: 'A', pct: k.pct!, direction: k.direction! } : { type: k.type, name: 'A', price_rupees: k.price! / 100 };
    const rule = { id: 'r', rearm: k.rearm ?? false, ...rest } as AlertRule;
    let state = NEW_RULE;
    const rings: number[] = [];
    steps.forEach((s, i) => {
      const minute = s.minute ?? 600;
      const r = stepRule(rule, state, ruleHolds(rule, { minute, price: s.price ?? null, ref: k.ref ?? null })!, fromIst(DAY, hhmm(minute)));
      state = r.state;
      if (r.ring !== null) rings.push(i);
    });
    expect(rings).toEqual(want.rings_at_step_index);
  });
  it('a move and a time ring at most once a day, also when they can ring again', () => {
    const rule: AlertRule = { id: 'r', rearm: true, type: 'pct_move', name: 'A', pct: 1, direction: 'any' };
    let state = NEW_RULE;
    const ring = (holds: boolean, day: string) => {
      const r = stepRule(rule, state, holds, fromIst(day, '11:00'));
      state = r.state;
      return r.ring;
    };
    expect([ring(true, DAY), ring(false, DAY), ring(true, DAY), ring(false, '2026-12-23'), ring(true, '2026-12-23')]).toEqual([1, null, null, null, 1]);
  });
  it('an unknown price or an unknown last price is not checked, and the card says why', async () => {
    const t = await telegram();
    const r = rig(t, { alerts: { rules: [{ id: 'a', rearm: false, type: 'above', name: 'INFY', price_rupees: 50 }, { id: 'b', rearm: false, type: 'pct_move', name: 'INFY', pct: 1, direction: 'any' }, { id: 'c', rearm: false, type: 'below', name: 'GONE', price_rupees: 500 }] } });
    r.price = null;
    await r.tick();
    expect(r.alerts.page().rules['a']!.notChecked).toBe('Not checked now: no fresh price of INFY');
    r.price = 10_500;
    r.ref = null;
    await r.tick();
    expect(r.alerts.page().rules['b']!.notChecked).toBe("Not checked: yesterday's last price of INFY is not known");
    expect(r.alerts.page().rules['c']!.notChecked).toBe('Not checked: GONE is not on your watchlist any more');
    await r.drain();
    expect(t.texts()).toEqual(['[APP] 10:00 IST Your alert: INFY at or above ₹50.00. Price now ₹105.00.']);
    expect(r.alerts.page().rules['a']).toMatchObject({ armed: false, notChecked: null });
  });
  it('REPLAY, no login and a closed day never ring', async () => {
    const t = await telegram();
    const r = rig(t, { alerts: { rules: [{ id: 'a', rearm: true, type: 'above', name: 'INFY', price_rupees: 50 }] } });
    for (const change of [{ mode: 'REPLAY' as Mode }, { mode: 'PAPER' as Mode, loggedIn: false }, { loggedIn: true, trading: false }]) {
      Object.assign(r, change);
      await r.tick();
    }
    expect(t.texts()).toEqual([]);
  });
  it('a time that had passed when the owner made the alert waits for the next market day', async () => {
    const t = await telegram();
    const rules: AlertRule[] = [{ id: 'a', rearm: false, type: 'time', at: '09:30' }];
    const r = rig(t, { alerts: { rules } });
    r.alerts.rulesSaved([], rules);
    await r.tick();
    expect(t.texts()).toEqual([]);
    r.now = fromIst('2026-12-23', '09:29');
    await r.tick();
    r.now = fromIst('2026-12-23', '09:30');
    await r.tick();
    expect(t.texts()).toEqual(['[APP] 09:30 IST Your alert: it is past 09:30.']);
  });
});

describe('O19 items 3 and 4: the queue', () => {
  it('sends a trade once when it opens and once when it closes, also after a restart', async () => {
    const t = await telegram();
    const r = rig(t);
    await r.tick();
    r.db.savePosition(trade());
    await r.tick();
    await r.tick();
    r.db.savePosition(trade({ state: 'CLOSED', exitPaise: 152_000, exitReason: 'TARGET', closedAt: r.now, net: 12_345 }));
    await r.tick();
    const again = rig(t, { db: r.db });
    again.now = r.now + 60_000;
    await again.tick();
    await again.drain();
    expect(t.texts()).toEqual(['[LIVE] 10:00 IST Trade opened: INFY LONG, 10 at ₹1,500.00. Stop-loss ₹1,490.00, target ₹1,520.00.', '[LIVE] 10:00 IST Trade closed: INFY LONG, 10 at ₹1,520.00, because the target was reached.']);
  });
  it('turning PAPER trades on does not send the trades from before', async () => {
    const t = await telegram();
    const r = rig(t);
    r.db.savePosition(trade({ id: 'old', mode: 'PAPER' }));
    r.now += MINUTE;
    await r.tick();
    r.settings = { ...r.settings, alerts: { ...r.settings.alerts, paper_trades: true } };
    await r.tick();
    r.db.savePosition(trade({ id: 'new', mode: 'PAPER', openedAt: r.now + 10 }));
    await r.tick();
    expect(t.texts()).toHaveLength(1);
    expect(t.texts()[0]).toMatch(/^\[PAPER\].*paper, not real$/);
  });
  it('tries again after 5, 30 and 120 seconds, then drops it with one line in Activity', async () => {
    const t = await telegram();
    t.state.answer = () => ({ status: 400, body: { ok: false, error_code: 400, description: 'Bad Request: chat not found' } });
    const r = rig(t);
    const start = r.now;
    r.alerts.raise('X', 'APP', 'hello');
    const at: number[] = [];
    for (let i = 0; i < 200; i++) {
      const before = t.state.sent.length;
      await r.tick();
      if (t.state.sent.length > before) at.push((r.now - start) / 1000);
    }
    expect(at).toEqual([1, 6, 36, 156]);
    expect(r.said).toEqual(['An alert could not be sent and was dropped: Telegram said "Bad Request: chat not found". Trading is not affected.']);
    expect(r.alerts.page().last).toMatchObject({ ok: false });
  });
  it('only an answer with ok true counts, whatever the status says', async () => {
    const t = await telegram();
    t.state.answer = (n) => ({ status: 200, body: [{ ok: 'true' }, '<html>', { result: {} }, { ok: true }][n - 1] });
    const r = rig(t);
    r.alerts.raise('X', 'APP', 'hello');
    for (let i = 0; i < 160; i++) await r.tick();
    expect(t.state.sent).toHaveLength(4);
    expect(r.alerts.page().last).toMatchObject({ ok: true });
  });
  it('at most one a second, and the 100th of a day is the last', async () => {
    const t = await telegram();
    const r = rig(t);
    for (let i = 0; i < 130; i++) r.alerts.raise(`K${i}`, 'APP', `n ${i}`);
    await r.tick();
    await r.tick(400);
    expect(t.state.sent).toHaveLength(1);
    await r.drain();
    expect(t.state.sent).toHaveLength(MOST_A_DAY);
    expect(t.texts().at(-1)).toMatch(/^\[APP\] \d\d:\d\d IST Alert limit reached\. No more alerts today\.$/);
    expect(await r.alerts.test()).toEqual({ ok: false, why: 'The limit of 100 alerts for today is reached.' });
    r.now = fromIst('2026-12-23', '10:00');
    r.alerts.raise('next day', 'APP', 'hello');
    await r.tick();
    expect(t.texts().at(-1)).toContain('hello');
  });
  it('one that was on its way when the app stopped is not sent a second time', async () => {
    const t = await telegram();
    const r = rig(t);
    r.alerts.raise('X', 'APP', 'hello');
    r.db.saveAlert({ ...r.db.alertByKey('X')!, state: 'SENDING', tries: 1, day: DAY });
    const again = rig(t, { db: r.db });
    await again.tick();
    expect(t.texts()).toEqual([]);
    expect(r.db.alertByKey('X')).toMatchObject({ state: 'DROPPED' });
  });
  it('without both values nothing is queued and nothing is sent', async () => {
    const r = rig(null);
    r.db.savePosition(trade());
    r.conditions = [condition('KILL_ON')];
    await r.tick();
    r.alerts.raise('X', 'APP', 'hello');
    expect(r.db.alertsIn('WAITING')).toEqual([]);
    expect(r.alerts.page()).toMatchObject({ set: false, missing: ['TELEGRAM_BOT_TOKEN', 'TELEGRAM_CHAT_ID'] });
    expect(await r.alerts.test()).toEqual({ ok: false, why: 'The bot is not set up yet.' });
  });
});

describe('O19 items 5 and 6: what rings', () => {
  it('every condition of the app is in exactly one list', () => {
    const source = /interface Condition \{\s+id: ([^;]+);/.exec(readFileSync('server/api-types.ts', 'utf8'))![1]!;
    const ids = [...source.matchAll(/'(\w+)'/g)].map((m) => m[1]!);
    expect(ids).toHaveLength(19);
    expect(Object.keys(CONDITION_ALERTS).sort()).toEqual(ids.sort());
    const of = (list: string) => Object.entries(CONDITION_ALERTS).filter(([, l]) => l === list).length;
    expect([of('ALWAYS'), of('MARKET_HOURS'), of('NEVER')]).toEqual([10, 4, 5]);
  });
  const rings = async (r: ReturnType<typeof rig>, minutes: number) => {
    for (let i = 0; i < minutes * 2; i++) await r.tick(30_000);
  };
  it('a problem rings when it appears, again only after it was gone for 30 minutes, and at most 3 times a day', async () => {
    const t = await telegram();
    const r = rig(t, { at: '09:20' });
    const episode = async (on: number, off: number) => {
      r.conditions = [condition('MISMATCH')];
      await rings(r, on);
      r.conditions = [];
      await rings(r, off);
    };
    await episode(5, 10);
    await episode(5, 29);
    expect(t.texts()).toEqual(['[APP] 09:20 IST Title of MISMATCH. Do this.']);
    await episode(5, 31);
    expect(t.texts()).toHaveLength(1);
    await episode(5, 31);
    await episode(5, 31);
    await episode(5, 31);
    await episode(5, 31);
    expect(t.texts()).toHaveLength(3);
  });
  it('a restart does not ring it again', async () => {
    const t = await telegram();
    const r = rig(t);
    r.conditions = [condition('KILL_ON')];
    await r.tick();
    const again = rig(t, { db: r.db });
    again.conditions = r.conditions;
    again.now = r.now + 5 * MINUTE;
    await again.tick();
    await again.drain();
    expect(t.texts()).toHaveLength(1);
  });
  it('a price problem rings only in market hours and only once it lasted two minutes', async () => {
    const t = await telegram();
    const r = rig(t, { at: '10:00' });
    r.conditions = [condition('DATA_STALE')];
    await rings(r, 1);
    r.conditions = [];
    await rings(r, 1);
    r.conditions = [condition('DATA_STALE')];
    await rings(r, 2);
    expect(t.texts()).toEqual([]);
    await rings(r, 1);
    expect(t.texts()).toHaveLength(1);
    const early = rig(t, { at: '08:00' });
    early.conditions = [condition('NEEDS_LOGIN')];
    await rings(early, 74);
    expect(t.texts()).toHaveLength(1);
    await rings(early, 2);
    expect(t.texts().at(-1)).toBe('[APP] 09:15 IST Title of NEEDS_LOGIN. Do this.');
  });
  it('a condition of the Never list stays quiet', async () => {
    const t = await telegram();
    const r = rig(t);
    r.conditions = (Object.keys(CONDITION_ALERTS) as Condition['id'][]).filter((id) => CONDITION_ALERTS[id] === 'NEVER').map(condition);
    await rings(r, 5);
    expect(t.texts()).toEqual([]);
  });
  it('morning at 09:00 and summary at 15:40, once each, on a market day only', async () => {
    const t = await telegram();
    const r = rig(t, { at: '08:59', alerts: { morning: true, summary: true } });
    r.loggedIn = false;
    for (let i = 0; i < 4; i++) await r.tick(30_000);
    r.db.savePosition(trade({ mode: 'PAPER', state: 'CLOSED', closedAt: r.now, net: 500 }));
    r.now = fromIst(DAY, '15:40') - 1000;
    await r.tick();
    await r.tick();
    await r.tick();
    expect(t.texts()).toEqual([
      '[APP] 09:00 IST Log in to Zerodha before 09:15. Mode PAPER, kill switch off. Strategies ticked: Default, Shraddha 1.',
      '[PAPER] 15:40 IST Day summary: 1 trade closed, 1 won, 0 lost. paper, not real',
    ]);
    const closed = rig(t, { at: '09:01', alerts: { morning: true } });
    closed.trading = false;
    await closed.tick();
    expect(t.texts()).toHaveLength(2);
  });
});

describe('O19 in the whole app', () => {
  it('sends a PAPER trade, never holds a secret, and the answer page has none either', async () => {
    const lines: string[] = [];
    const spy = vi.spyOn(process.stdout, 'write').mockImplementation((x) => (lines.push(String(x)), true));
    const t = await telegram();
    const p = await paperServer({ at: '13:40', env: t.env });
    closers.push(p.close);
    const cookie = await p.login();
    const { settings } = p.rt.changeSetting('alerts', { ...p.rt.getSettings().alerts, paper_trades: true });
    expect(settings.alerts.paper_trades).toBe(true);
    await p.rt.switchMode('PAPER');
    await p.zerodhaLogin();
    await p.step();
    await vi.waitFor(() => expect(p.kite.subscribed.get(111)).toBe('full'));
    await p.candleCloses('13:45');
    await vi.waitFor(() => expect(p.rt.state().open).toMatchObject([{ state: 'OPEN' }]), { timeout: 5000 });
    await vi.waitFor(async () => {
      p.advance(1000);
      await p.step();
      expect(t.texts().some((x) => x.includes('Trade opened: MADEUP LONG'))).toBe(true);
    }, { timeout: 5000 });
    const res = await p.app.inject({ url: '/api/alerts', headers: { cookie } });
    expect(res.statusCode).toBe(200);
    expect((await p.app.inject({ url: '/api/alerts' })).statusCode).toBe(401);
    p.advance(1100);
    expect((await p.app.inject({ method: 'POST', url: '/api/alerts/test', headers: { cookie } })).json()).toEqual({ ok: true });
    const everything = [res.body, JSON.stringify(p.rt.state()), JSON.stringify(p.rt.getSettings()), lines.join('')].join('\n');
    for (const secret of [t.token, t.chatId]) expect(everything).not.toContain(secret);
    const capital = ['2,00,000', '200000'];
    for (const secret of [t.token, t.chatId, p.kite.userId, ...p.kite.accessTokens, ...capital]) expect(t.texts().join('\n')).not.toContain(secret);
    spy.mockRestore();
  }, 30_000);

  it('N11.9: Telegram hanging does not delay a PAPER trade by a moment', async () => {
    const t = await telegram();
    t.state.hangMs = 30_000;
    const p = await paperServer({ at: '13:40', env: t.env });
    closers.push(p.close);
    p.rt.changeSetting('alerts', { ...p.rt.getSettings().alerts, paper_trades: true });
    await p.rt.switchMode('PAPER');
    await p.zerodhaLogin();
    await p.step();
    await vi.waitFor(() => expect(p.kite.subscribed.get(111)).toBe('full'));
    void p.rt.alerts.test();
    await vi.waitFor(() => expect(t.state.sent).toHaveLength(1));
    const start = performance.now();
    await p.candleCloses('13:45');
    await vi.waitFor(() => expect(p.rt.state().open).toMatchObject([{ state: 'OPEN' }]), { timeout: 5000 });
    expect(performance.now() - start).toBeLessThan(4000);
    expect(t.state.sent).toHaveLength(1);
  }, 30_000);
});

describe('S12: the channel only sends', () => {
  const files = (dir: string): string[] => readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((f) => /\.tsx?$/.test(f)).map((f) => `${dir}/${f}`);
  it('only the script the owner runs by hand reads from Telegram, and nothing sets a webhook', () => {
    const all = ['core', 'engine', 'brokers', 'ai', 'server', 'scripts', 'web/src'].flatMap(files);
    expect(all.filter((f) => /getUpdates/.test(readFileSync(f, 'utf8')))).toEqual(['scripts/telegram-setup.ts']);
    expect(all.filter((f) => /setWebhook/i.test(readFileSync(f, 'utf8')))).toEqual([]);
  });
  it('nothing in engine/ or brokers/ imports alerts, scan, filings or the time machine (S13)', () => {
    const bad = ['engine', 'brokers'].flatMap(files).filter((f) => /from '[^']*(alerts|scanner|\/scan\.ts|filings|timemachine|time-machine)[^']*'/.test(readFileSync(f, 'utf8')));
    expect(bad).toEqual([]);
  });
  it('npm run telegram-setup prints the chat IDs and nothing else', async () => {
    const t = await telegram();
    t.state.updates = [{ update_id: 1, message: { text: 'sell everything', chat: { id: 42, first_name: 'X' } } }, { update_id: 2, message: { chat: { id: 42 } } }, { update_id: 3 }];
    const out = await new Promise<string>((done, fail) => execFile(process.execPath, ['scripts/telegram-setup.ts'], { env: { ...process.env, ...t.env } }, (err, stdout, stderr) => (err ? fail(err) : done(stdout + stderr))));
    expect(out).toBe('42\n');
    expect(t.state.methods).toEqual(['getUpdates']);
  });
});

describe('S1, S2 and S7 for the bot token', () => {
  it('the secret scan finds one, and the log hides one', async () => {
    const t = await telegram();
    expect(scanText(`x = ${t.token}`)).toContain('Telegram bot token');
    // One that was never registered, so only the pattern can find it.
    expect(scrub(`POST /bot${t.token.replace('1', '7')}/sendMessage failed`)).toBe('POST /[hidden]/sendMessage failed');
  });
  it('the address of Telegram can only be changed to this machine', async () => {
    await expect(testServer({ env: { TELEGRAM_API_ROOT: 'https://evil.example' } })).rejects.toThrow('TELEGRAM_API_ROOT may only point at this machine');
  });
});

describe('S6: the server checks every alert setting', () => {
  const db = new Db(':memory:');
  const s = strategy as never;
  const save = (rules: unknown, more: object = {}) => saveSection(db, s, 'alerts', { ...defaultSettings(s).alerts, ...more, rules });
  it('gives a new rule its ID and keeps a rule it knows as it was', () => {
    const [rule] = save([{ type: 'above', name: 'NIFTY', price_rupees: 24000, id: 'mine' }]).settings.alerts.rules;
    expect(rule).toMatchObject({ type: 'above', name: 'NIFTY', price_rupees: 24000, rearm: false });
    expect(rule!.id).not.toBe('mine');
    const again = save([{ ...rule, price_rupees: 1 }]).settings.alerts.rules;
    expect(again).toEqual([rule]);
  });
  it.each([
    ['a name that is not watched', { type: 'above', name: 'NOPE', price_rupees: 5 }, 'Choose a name from your watchlist'],
    ['no price', { type: 'below', name: 'NIFTY', price_rupees: 0 }, 'Enter a price above 0'],
    ['a move of 0', { type: 'pct_move', name: 'NIFTY', pct: 0, direction: 'up' }, 'Enter a move from 0.1 to 50 percent'],
    ['no direction', { type: 'pct_move', name: 'NIFTY', pct: 3, direction: 'either' }, 'Choose up, down or either'],
    ['a bad time', { type: 'time', at: '25:00' }, 'Enter a time as HH:MM'],
    ['another type', { type: 'buy', name: 'NIFTY' }, 'Choose what the alert looks at'],
  ])('refuses %s', (_what, rule, why) => {
    expect(save([rule]).errors).toEqual({ rules: why });
  });
  it('refuses more than 20, and a switch that is not on or off', () => {
    expect(save(Array.from({ length: 21 }, () => ({ type: 'time', at: '10:00' }))).errors).toEqual({ rules: 'At most 20 alerts of your own' });
    expect(save([], { morning: 'yes' }).errors).toEqual({ morning: 'Choose on or off' });
  });
  it('settings saved before alerts existed get the defaults', () => {
    const old = new Db(':memory:');
    const { alerts: _none, ...before } = defaultSettings(s);
    old.setKv('settings', before);
    expect(loadSettings(old, s).alerts).toEqual({ live_trades: true, paper_trades: false, morning: true, summary: true, filings: false, amounts: false, rules: [] });
  });
});
