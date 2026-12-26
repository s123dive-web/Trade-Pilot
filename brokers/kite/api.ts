// Read-only Kite Connect v3 client (D21). It can log in, list instruments and read candles.
// It has no order function, so nothing here can place, change or cancel a real order.
import { createHash } from 'node:crypto';

/** TOKEN: log in again. RATE: slow down. NETWORK: no answer. REFUSED: Kite said no. DATA: the answer was not usable. */
export type KiteTrouble = 'TOKEN' | 'RATE' | 'NETWORK' | 'REFUSED' | 'DATA';
export class KiteError extends Error {
  readonly kind: KiteTrouble;
  constructor(kind: KiteTrouble, message: string) {
    super(message);
    this.kind = kind;
  }
}

export interface KiteLogin {
  accessToken: string;
  userId: string;
}
/** One row as Kite sends it: time, open, high, low, close, volume. */
export type RawCandle = [string, number, number, number, number, number];

const TIMEOUT_MS = 15_000;
/** Kite allows 3 historical requests a second. */
const HISTORY_GAP_MS = 350;
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

export class KiteApi {
  readonly apiKey: string;
  private readonly root: string;
  private historyTurn: Promise<unknown> = Promise.resolve();

  constructor(o: { root: string; apiKey: string }) {
    this.root = o.root;
    this.apiKey = o.apiKey;
  }

  /** C3 item 4: swaps the one-time request token for today's access token. */
  async login(requestToken: string, apiSecret: string): Promise<KiteLogin> {
    const checksum = createHash('sha256').update(this.apiKey + requestToken + apiSecret).digest('hex');
    const body = new URLSearchParams({ api_key: this.apiKey, request_token: requestToken, checksum });
    const data = await this.json(await this.send('/session/token', { method: 'POST', body }));
    if (!isObject(data) || typeof data['access_token'] !== 'string' || typeof data['user_id'] !== 'string') throw new KiteError('DATA', 'The login answer had no access token');
    return { accessToken: data['access_token'], userId: data['user_id'] };
  }
  async logout(accessToken: string): Promise<void> {
    await this.json(await this.send(`/session/token?${new URLSearchParams({ api_key: this.apiKey, access_token: accessToken })}`, { method: 'DELETE' }));
  }
  /** The instruments list of one exchange, as CSV text. fetch unpacks the gzip. */
  async instruments(exchange: string, accessToken: string): Promise<string> {
    const res = await this.send(`/instruments/${exchange}`, { headers: this.auth(accessToken) }, 60_000);
    return res.text();
  }
  async candles(token: number, from: string, to: string, accessToken: string): Promise<RawCandle[]> {
    const turn = this.historyTurn.then(() => new Promise((r) => setTimeout(r, HISTORY_GAP_MS)));
    const mine = this.historyTurn;
    this.historyTurn = turn;
    await mine;
    const data = await this.json(await this.send(`/instruments/historical/${token}/15minute?${new URLSearchParams({ from, to })}`, { headers: this.auth(accessToken) }));
    const rows = isObject(data) ? data['candles'] : null;
    if (!Array.isArray(rows)) throw new KiteError('DATA', 'The answer had no candles');
    const good = rows.every((r) => Array.isArray(r) && typeof r[0] === 'string' && !Number.isNaN(Date.parse(r[0])) && [1, 2, 3, 4, 5].every((i) => typeof r[i] === 'number' && Number.isFinite(r[i]) && r[i] >= 0));
    if (!good) throw new KiteError('DATA', 'A candle was not readable');
    return rows as RawCandle[];
  }

  private auth(accessToken: string): Record<string, string> {
    return { Authorization: `token ${this.apiKey}:${accessToken}` };
  }
  private async send(path: string, init: { method?: string; body?: URLSearchParams; headers?: Record<string, string> }, timeout = TIMEOUT_MS): Promise<Response> {
    let res: Response;
    try {
      res = await fetch(this.root + path, { ...init, headers: { 'X-Kite-Version': '3', ...init.headers }, redirect: 'error', signal: AbortSignal.timeout(timeout) });
    } catch {
      // The original error can hold the full address, so it is not passed on (S7).
      throw new KiteError('NETWORK', 'Kite did not answer');
    }
    if (res.ok) return res;
    const said = (await res.json().catch(() => null)) as { error_type?: string; message?: string } | null;
    const words = typeof said?.message === 'string' ? said.message.slice(0, 200) : `status ${res.status}`;
    if (said?.error_type === 'TokenException') throw new KiteError('TOKEN', words);
    if (res.status === 429) throw new KiteError('RATE', words);
    throw new KiteError('REFUSED', words);
  }
  private async json(res: Response): Promise<unknown> {
    const body = (await res.json().catch(() => null)) as unknown;
    if (!isObject(body) || body['status'] !== 'success') throw new KiteError('DATA', 'Kite sent an answer that was not readable');
    return body['data'];
  }
}
