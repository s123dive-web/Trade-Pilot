import { chmodSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { buildApp } from './app.ts';
import { Db } from './db.ts';
import { readEnv, type Env } from './env.ts';
import { log } from './log.ts';
import { Runtime } from './runtime.ts';

let env: Env;
try {
  env = readEnv(process.env);
} catch (err) {
  console.error((err as Error).message);
  process.exit(1);
}
mkdirSync(env.dataDir, { recursive: true, mode: 0o700 });
const file = join(env.dataDir, 'tradepilot.db');
const db = new Db(file);
chmodSync(file, 0o600);

const runtime = new Runtime({ env, db, backupDir: env.backupDir });
await runtime.start();
const app = await buildApp(runtime);
await app.listen({ host: env.host, port: env.port });
log('server', `TradePilot is running on http://${env.host}:${env.port} in ${runtime.currentMode().mode} mode`);

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    void (async () => {
      await runtime.stop();
      await app.close();
      db.close();
      process.exit(0);
    })();
  });
}
