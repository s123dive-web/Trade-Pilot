// HTTP and WebSocket API. Every /api route needs the owner's session, except login (S5).
import { createHmac, randomBytes } from 'node:crypto';
import { join } from 'node:path';
import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import websocket from '@fastify/websocket';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import { istDateTime } from '../core/time.ts';
import type { JournalPage, ModeAnswer } from './api-types.ts';
import { log } from './log.ts';
import { verifyPassword } from './password.ts';
import type { Runtime } from './runtime.ts';

const COOKIE = 'tp_session';
const SESSION_MS = 12 * 60 * 60 * 1000;
const PUSH_MS = 250;
const PUBLIC_ROUTES = new Set(['/api/login']);
const cookieOptions = { path: '/', httpOnly: true, secure: true, sameSite: 'strict' } as const;

const str = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined);
const field = (body: unknown, key: string): unknown => (typeof body === 'object' && body !== null ? (body as Record<string, unknown>)[key] : undefined);

/** Stops a spreadsheet from running a cell as a formula. */
export function csvCell(v: unknown): string {
  if (v === null || v === undefined) return '';
  const s = typeof v === 'string' && /^[=+\-@\t\r]/.test(v) ? `'${v}` : String(v);
  return /[",\n\r]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
}

export interface AppOptions {
  webRoot?: string;
  /** Lets a test list every route that exists. */
  onRoute?: (method: string, url: string) => void;
  /** How often every page gets the state when nothing changes. */
  beatMs?: number;
}

export async function buildApp(rt: Runtime, o: AppOptions = {}): Promise<FastifyInstance> {
  // Fastify's own request log is off, because it prints URLs and those can hold a request_token (S7).
  const app = Fastify({ logger: false, trustProxy: 'loopback', bodyLimit: 64 * 1024 });
  const sessionId = (token: string): string => createHmac('sha256', rt.env.sessionSecret).update(token).digest('hex');
  const loggedIn = (req: FastifyRequest): boolean => {
    const token = req.cookies[COOKIE];
    return token !== undefined && rt.db.hasSession(sessionId(token), Date.now());
  };
  const sameOrigin = (req: FastifyRequest): boolean => {
    const origin = req.headers.origin;
    if (!origin) return true;
    if (origin === rt.env.publicOrigin) return true;
    return URL.canParse(origin) && new URL(origin).host === req.headers.host;
  };

  app.addHook('onRoute', (r) => [r.method].flat().forEach((m) => o.onRoute?.(m, r.url)));
  await app.register(cookie);
  await app.register(rateLimit, { global: false });
  await app.register(websocket, { options: { maxPayload: 1024 } });

  app.addHook('onRequest', async (req, reply) => {
    void reply.headers({
      'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Strict-Transport-Security': 'max-age=31536000',
    });
    const path = req.routeOptions.url ?? req.url;
    if (!path.startsWith('/api')) return;
    void reply.header('Cache-Control', 'no-store');
    if (req.method !== 'GET' || req.headers.upgrade) {
      if (!sameOrigin(req)) return reply.code(403).send({ error: 'This request came from another site.' });
    }
    if (!PUBLIC_ROUTES.has(path) && !loggedIn(req)) return reply.code(401).send({ error: 'Log in first.' });
  });

  app.setErrorHandler((err: Error & { statusCode?: number }, req, reply) => {
    const code = err.statusCode ?? 500;
    if (code === 429) return reply.code(429).send({ error: 'Too many attempts. Wait one minute, then try again.' });
    if (code < 500) return reply.code(code).send({ error: 'The request was not valid.' });
    log('api', `${req.method} ${req.routeOptions.url ?? 'unknown route'} failed`, err);
    return reply.code(500).send({ error: 'Something went wrong on the server. Try again, and check the server log if it repeats.' });
  });

  app.post('/api/login', { config: { rateLimit: { max: 5, timeWindow: '1 minute' } } }, async (req, reply) => {
    const password = field(req.body, 'password');
    if (typeof password !== 'string' || password.length > 200 || !verifyPassword(password, rt.env.passwordHash)) return reply.code(401).send({ error: 'Wrong password.' });
    const token = randomBytes(32).toString('base64url');
    rt.db.addSession(sessionId(token), Date.now() + SESSION_MS);
    return reply.setCookie(COOKIE, token, { ...cookieOptions, maxAge: SESSION_MS / 1000 }).send({ ok: true });
  });
  app.post('/api/logout', async (req, reply) => {
    rt.db.delSession(sessionId(req.cookies[COOKIE]!));
    return reply.clearCookie(COOKIE, cookieOptions).send({ ok: true });
  });

  app.get('/api/state', async () => rt.state());
  app.get('/api/ws', { websocket: true }, (socket, req) => {
    let timer: NodeJS.Timeout | null = null;
    const push = (): void => {
      // The beat calls this too. A timer left waiting would add one more sender every beat.
      if (timer) clearTimeout(timer);
      timer = null;
      if (!loggedIn(req)) return socket.close(4401, 'session ended');
      if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(rt.state()));
    };
    const off = rt.onChange(() => (timer ??= setTimeout(push, PUSH_MS)));
    // A steady beat, so the browser can tell a quiet market from a dead server.
    const beat = setInterval(push, o.beatMs ?? 5000);
    socket.on('close', () => {
      off();
      clearInterval(beat);
      if (timer) clearTimeout(timer);
    });
    push();
  });

  app.post('/api/mode', async (req, reply) => {
    const r = await rt.switchMode(String(field(req.body, 'mode')), field(req.body, 'phrase'), field(req.body, 'closePaper') === true);
    return reply.code(r.ok ? 200 : 409).send(r);
  });
  const answer = (reply: FastifyReply, r: ModeAnswer) => reply.code(r.ok ? 200 : 409).send(r);
  app.post('/api/kite/login-url', async (_req, reply) => answer(reply, rt.startKiteLogin()));
  app.post('/api/kite/session', async (req, reply) => answer(reply, await rt.finishKiteLogin(field(req.body, 'requestToken'), field(req.body, 'state'))));
  app.post('/api/kite/logout', async (_req, reply) => answer(reply, await rt.kiteLogout()));
  app.post('/api/ip-check', async (_req, reply) => answer(reply, await rt.checkIp()));

  app.post('/api/kill', async (req, reply) => {
    const on = field(req.body, 'on');
    if (typeof on !== 'boolean') return reply.code(400).send({ error: 'Say on: true or on: false.' });
    await rt.setKill(on);
    return { ok: true };
  });

  const SHOW: Record<string, string[]> = { trades: ['TAKEN', 'EXITED', 'NOT_FILLED'], skipped: ['SKIPPED'] };
  const journalPage = (query: unknown): JournalPage => {
    const { mode, label } = rt.currentMode();
    const day = str(field(query, 'day'));
    const facets = rt.db.journalFacets(mode);
    const show = str(field(query, 'show')) ?? '';
    const kinds = Object.hasOwn(SHOW, show) ? SHOW[show]! : null;
    const rows = rt.db.journal({ mode, day, underlying: str(field(query, 'instrument')) }).filter((r) => !kinds || kinds.includes(r.kind));
    const replays = rt.replaysOf(mode, rows.flatMap((r) => (r.kind === 'TAKEN' && r.positionId ? [r.positionId] : [])));
    return { mode, label, rows, ...facets, replays, summaries: rt.summaries(mode, facets.days.filter((d) => !day || d === day)) };
  };
  app.get('/api/journal', async (req) => journalPage(req.query));
  app.get('/api/journal.csv', async (req, reply) => {
    const { rows, mode, label } = journalPage(req.query);
    const head = ['time_ist', 'mode', 'note', 'kind', 'instrument', 'symbol', 'signal', 'code', 'reason', 'ai_written_text', 'qty', 'entry', 'stop', 'target', 'exit', 'gross', 'charges', 'net'];
    const money = (v: number | null) => (v === null ? null : v / 100);
    const lines = rows.map((r) =>
      [istDateTime(r.ts), r.mode, label, r.kind, r.underlying, r.symbol, r.signal, r.code, r.reason, r.aiText, r.qty, ...[r.entry, r.stop, r.target, r.exit, r.gross, r.charges, r.net].map(money)].map(csvCell).join(','),
    );
    return reply
      .header('Content-Type', 'text/csv; charset=utf-8')
      .header('Content-Disposition', `attachment; filename="tradepilot-journal-${mode.toLowerCase()}.csv"`)
      .send(`\uFEFF${[head.join(','), ...lines].join('\r\n')}\r\n`);
  });
  app.get('/api/results', async () => rt.results());
  app.post('/api/results/paper-seen', async () => {
    rt.paperResultsSeen();
    return { ok: true };
  });
  app.get('/api/history', async () => rt.historyPage());
  app.get('/api/history/long', async () => rt.historyLongPage());
  app.post('/api/history/run', async (_req, reply) => answer(reply, rt.runHistory()));
  app.get('/api/live', async () => rt.liveInfo());
  app.get('/api/connect', async () => rt.connect());
  app.get('/api/filings', async () => rt.filingsPage());
  app.get('/api/scan', async () => rt.scanPage());
  app.post('/api/scan/run', async (_req, reply) => answer(reply, rt.runScan()));
  app.get('/api/alerts', async () => rt.alertsPage());
  app.post('/api/alerts/test', async (_req, reply) => answer(reply, await rt.alerts.test()));
  app.get('/api/ai', async () => rt.aiInfo());
  app.get('/api/settings', async () => rt.settingsPage());
  app.put('/api/settings', async (req, reply) => {
    const r = rt.changeSetting(String(field(req.body, 'section')), field(req.body, 'values'));
    return reply.code(Object.keys(r.errors).length > 0 ? 400 : 200).send({ ...r, settings: rt.settingsPage() });
  });

  app.get('/api/settings/strategy', async () => rt.strategySets);
  app.post('/api/settings/strategy', async (req, reply) => {
    const [run, use, values] = [field(req.body, 'run'), field(req.body, 'use'), field(req.body, 'values')];
    const r = run === undefined ? rt.changeStrategy(use, values) : rt.changeRunning(run, use, values);
    return reply.code(Object.keys(r.errors).length > 0 ? 400 : 200).send({ ...r, settings: rt.settingsPage() });
  });

  // S9: outside /api because Kite has no session here. The checksum is the only key, and the body is read as raw text (Kite Connect v3 docs).
  await app.register(async (open) => {
    open.removeAllContentTypeParsers();
    open.addContentTypeParser('*', { parseAs: 'string', bodyLimit: 16 * 1024 }, (_req, body, done) => {
      try {
        done(null, JSON.parse(String(body)));
      } catch {
        done(null, null);
      }
    });
    open.post('/kite/postback', { config: { rateLimit: { max: 600, timeWindow: '1 minute' } } }, async (req, reply) => (rt.postback(req.body) ? { ok: true } : reply.code(403).send({ error: 'Not accepted.' })));
  });

  await app.register(fastifyStatic, { root: o.webRoot ?? join(import.meta.dirname, '../dist'), wildcard: false });
  app.setNotFoundHandler((req, reply) => {
    if (req.method !== 'GET' || req.url.startsWith('/api')) return reply.code(404).send({ error: 'Not found.' });
    // The app is one page. /kite/callback also lands here: it is public and holds no data (D20).
    return reply.header('Cache-Control', 'no-store').sendFile('index.html');
  });
  return app;
}
