import { chmodSync, mkdirSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { buildApp } from './app.ts';
import { Db } from './db.ts';
import { readEnv, type Env } from './env.ts';
import { BAD_SETUP, BEAT_MS, PORT_BUSY } from './exit-codes.ts';
import { log } from './log.ts';
import { Runtime } from './runtime.ts';

let env: Env;
try {
  env = readEnv(process.env);
} catch (err) {
  console.error((err as Error).message);
  process.exit(BAD_SETUP);
}
// Two copies would trade twice on one database, so look before touching it.
await new Promise<void>((free) => {
  const probe = createServer();
  probe.once('error', (err) => {
    console.error(`TradePilot cannot use port ${env.port}: ${(err as NodeJS.ErrnoException).code === 'EADDRINUSE' ? 'it is already running' : err.message}.`);
    process.exit(PORT_BUSY);
  });
  probe.listen(env.port, env.host, () => probe.close(() => free()));
});
// Anything unexpected ends the app cleanly in the log (S7), and the keeper starts it again (D62).
for (const what of ['uncaughtException', 'unhandledRejection'] as const) {
  process.on(what, (err: unknown) => {
    log('server', 'Stopping after an unexpected fault', err);
    process.exit(1);
  });
}
mkdirSync(env.dataDir, { recursive: true, mode: 0o700 });
const file = join(env.dataDir, 'tradepilot.db');
const db = new Db(file);
chmodSync(file, 0o600);

const runtime = new Runtime({ env, db, backupDir: env.backupDir, historyPath: join(env.dataDir, 'history.db'), timeMachinePath: join(env.dataDir, 'timemachine.db') });
await runtime.start();
const app = await buildApp(runtime);
await app.listen({ host: env.host, port: env.port });
log('server', `TradePilot is running on http://${env.host}:${env.port} in ${runtime.currentMode().mode} mode`);

let stopping = false;
const stop = async (): Promise<void> => {
  if (stopping) return;
  stopping = true;
  await runtime.stop();
  await app.close();
  db.close();
  process.exit(0);
};
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => void stop());
if (process.send) {
  // Tells the keeper that this program still answers, and stops with it.
  setInterval(() => process.connected && process.send?.('up'), BEAT_MS);
  process.once('disconnect', () => void stop());
  if (!process.connected) void stop(); // it was closed while starting
}
