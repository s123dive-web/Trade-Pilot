// Reads and checks the environment once at start. Values stay on the server (S2).
import { join } from 'node:path';
import { hideInLogs } from './log.ts';

export interface Env {
  passwordHash: string;
  sessionSecret: string;
  dataKey: Buffer;
  kiteApiKey: string | null;
  kiteApiSecret: string | null;
  anthropicKey: string | null;
  /** O19: where alerts go. Without both there are none. */
  telegramToken: string | null;
  telegramChatId: string | null;
  /** L1. Only the exact word true counts. */
  liveEnabled: boolean;
  host: string;
  port: number;
  publicOrigin: string | null;
  dataDir: string;
  /** Where the daily copies of the database go (D58). */
  backupDir: string;
  replayStepMs: number;
  /** Tests point these at a mock Kite server on this machine. */
  kiteApiRoot: string;
  kiteWsRoot: string;
  kiteLoginUrl: string;
  /** Answers with the caller's own IP address (L5). */
  ipEchoUrl: string;
  telegramRoot: string;
  /** NSE's public lists (O21). */
  nseRoot: string;
}

export function readEnv(e: NodeJS.ProcessEnv): Env {
  const problems: string[] = [];
  const passwordHash = e['OWNER_PASSWORD_HASH'] ?? '';
  if (!passwordHash.startsWith('scrypt$')) problems.push('OWNER_PASSWORD_HASH is missing. Run: npm run hash-password');
  const sessionSecret = e['SESSION_SECRET'] ?? '';
  if (sessionSecret.length < 32) problems.push('SESSION_SECRET is missing or short. Run: npm run make-keys');
  const dataKey = Buffer.from(e['DATA_KEY'] ?? '', 'base64');
  if (dataKey.length !== 32) problems.push('DATA_KEY must be 32 bytes in base64. Run: npm run make-keys');
  for (const name of ['KITE_API_ROOT', 'KITE_WS_ROOT', 'KITE_LOGIN_URL', 'IP_ECHO_URL', 'TELEGRAM_API_ROOT', 'NSE_FEED_ROOT']) {
    // Test-only overrides. Anything but this machine could receive a secret.
    if (e[name] && !['localhost', '127.0.0.1'].includes(new URL(e[name]).hostname)) problems.push(`${name} may only point at this machine`);
  }
  if (problems.length > 0) throw new Error(`Cannot start:\n- ${problems.join('\n- ')}`);
  for (const name of ['OWNER_PASSWORD_HASH', 'SESSION_SECRET', 'DATA_KEY', 'KITE_API_KEY', 'KITE_API_SECRET', 'ANTHROPIC_API_KEY', 'TELEGRAM_BOT_TOKEN', 'TELEGRAM_CHAT_ID']) hideInLogs(e[name]);
  return {
    passwordHash,
    sessionSecret,
    dataKey,
    kiteApiKey: e['KITE_API_KEY'] || null,
    kiteApiSecret: e['KITE_API_SECRET'] || null,
    anthropicKey: e['ANTHROPIC_API_KEY'] || null,
    telegramToken: e['TELEGRAM_BOT_TOKEN'] || null,
    telegramChatId: e['TELEGRAM_CHAT_ID'] || null,
    liveEnabled: e['LIVE_TRADING_ENABLED'] === 'true',
    host: e['HOST'] || '127.0.0.1',
    port: Number(e['PORT'] || 8080),
    publicOrigin: e['PUBLIC_ORIGIN'] || null,
    dataDir: e['DATA_DIR'] || './data',
    backupDir: e['BACKUP_DIR'] || join(e['DATA_DIR'] || './data', 'backups'),
    replayStepMs: Number(e['REPLAY_STEP_MS'] || 600),
    kiteApiRoot: e['KITE_API_ROOT'] || 'https://api.kite.trade',
    kiteWsRoot: e['KITE_WS_ROOT'] || 'wss://ws.kite.trade',
    kiteLoginUrl: e['KITE_LOGIN_URL'] || 'https://kite.zerodha.com/connect/login',
    ipEchoUrl: e['IP_ECHO_URL'] || 'https://checkip.amazonaws.com',
    telegramRoot: e['TELEGRAM_API_ROOT'] || 'https://api.telegram.org',
    nseRoot: e['NSE_FEED_ROOT'] || 'https://nsearchives.nseindia.com',
  };
}
