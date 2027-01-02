// Starts the real server on a free port with throw-away keys and an empty database.
import { randomBytes } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { hashPassword } from '../../server/password.ts';
import { buildApp } from '../../server/app.ts';
import { Db } from '../../server/db.ts';
import { readEnv } from '../../server/env.ts';
import { Runtime, type RuntimeDeps } from '../../server/runtime.ts';
import { emptyHolidays, emptyRates } from './load.ts';

export const TEST_PASSWORD = 'only-for-tests';

export function testEnv(over: Record<string, string> = {}) {
  return readEnv({
    OWNER_PASSWORD_HASH: hashPassword(TEST_PASSWORD), SESSION_SECRET: randomBytes(32).toString('hex'), DATA_KEY: randomBytes(32).toString('base64'),
    REPLAY_STEP_MS: '1', NSE_FEED_ROOT: 'http://127.0.0.1:9', ...over,
  });
}
export async function testServer(o: { env?: Record<string, string>; db?: Db } & Partial<Omit<RuntimeDeps, 'env' | 'db'>> = {}) {
  const { env, db = new Db(':memory:'), ...rest } = o;
  const rt = new Runtime({ env: testEnv(env), db, charges: emptyRates, holidays: emptyHolidays, ...rest });
  await rt.start();
  const routes: { method: string; url: string }[] = [];
  const app = await buildApp(rt, { onRoute: (method, url) => routes.push({ method, url }) });
  const login = async (): Promise<string> => {
    const res = await app.inject({ method: 'POST', url: '/api/login', payload: { password: TEST_PASSWORD } });
    return `tp_session=${res.cookies.find((c) => c.name === 'tp_session')!.value}`;
  };
  const listen = async (): Promise<string> => {
    await app.listen({ host: '127.0.0.1', port: 0 });
    return `http://localhost:${(app.server.address() as AddressInfo).port}`;
  };
  const close = async (): Promise<void> => {
    await rt.stop();
    // A page that is still open can connect again while the server stops, and Fastify would wait for it.
    const cut = setInterval(() => app.server.closeAllConnections(), 100);
    await app.close().finally(() => clearInterval(cut));
  };
  return { rt, app, db, routes, login, listen, close };
}
