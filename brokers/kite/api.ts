// Read-only Kite Connect v3 client (D21). It can log in, list instruments and read candles.
// It has no order function. Those are in orders.ts, which only server/live.ts may use (S10).
import { createHash } from 'node:crypto';
import { isObject, KiteError, type KiteHttp } from './http.ts';

export { KiteError };

export interface KiteLogin {
  accessToken: string;
  userId: string;
}
/** One row as Kite sends it: time, open, high, low, close, volume. */
export type RawCandle = [string, number, number, number, number, number];

/** Kite allows 3 historical requests a second, and 1 quote request. */
const HISTORY_GAP_MS = 350;
const QUOTE_GAP_MS = 1_050;
/** A signal waits for this answer, so not for long. */
const QUOTE_TIMEOUT_MS = 5_000;
const LOGIN_CHECK_TIMEOUT_MS = 5_000;

export class KiteApi {
  readonly apiKey: string;
  private readonly http: KiteHttp;
  private historyTurn: Promise<unknown> = Promise.resolve();
  private quoteTurn: Promise<unknown> = Promise.resolve();

  constructor(http: KiteHttp) {
    this.http = http;
    this.apiKey = http.apiKey;
  }

  /** D51: how far this computer's clock is ahead of Kite's (below 0: behind). null when Kite has not said the time. */
  clockOffMs(): number | null {
    return this.http.clockOffMs();
  }

  /** C3 item 4: swaps the one-time request token for today's access token. */
  async login(requestToken: string, apiSecret: string): Promise<KiteLogin> {
    const checksum = createHash('sha256').update(this.apiKey + requestToken + apiSecret).digest('hex');
    const body = new URLSearchParams({ api_key: this.apiKey, request_token: requestToken, checksum });
    const data = await this.http.json(await this.http.send('/session/token', { method: 'POST', body }));
    if (!isObject(data) || typeof data['access_token'] !== 'string' || typeof data['user_id'] !== 'string') throw new KiteError('DATA', 'The login answer had no access token');
    return { accessToken: data['access_token'], userId: data['user_id'] };
  }
  async logout(accessToken: string): Promise<void> {
    await this.http.json(await this.http.send(`/session/token?${new URLSearchParams({ api_key: this.apiKey, access_token: accessToken })}`, { method: 'DELETE' }));
  }
  /** D97: 'REFUSED' only when Kite itself says the token is no good. 'UNKNOWN' when it could not be asked. */
  async checkLogin(accessToken: string): Promise<'GOOD' | 'REFUSED' | 'UNKNOWN'> {
    try {
      await this.http.json(await this.http.send('/user/profile', { headers: this.http.auth(accessToken) }, LOGIN_CHECK_TIMEOUT_MS));
      return 'GOOD';
    } catch (err) {
      if (!(err instanceof KiteError)) throw err;
      return err.kind === 'TOKEN' ? 'REFUSED' : 'UNKNOWN';
    }
  }
  /** The instruments list of one exchange, as CSV text. fetch unpacks the gzip. */
  async instruments(exchange: string, accessToken: string): Promise<string> {
    const res = await this.http.send(`/instruments/${exchange}`, { headers: this.http.auth(accessToken) }, 60_000);
    return res.text();
  }
  async candles(token: number, from: string, to: string, accessToken: string, interval: 'minute' | '15minute' | 'day' = '15minute'): Promise<RawCandle[]> {
    const turn = this.historyTurn.then(() => new Promise((r) => setTimeout(r, HISTORY_GAP_MS)));
    const mine = this.historyTurn;
    this.historyTurn = turn;
    await mine;
    const data = await this.http.json(await this.http.send(`/instruments/historical/${token}/${interval}?${new URLSearchParams({ from, to })}`, { headers: this.http.auth(accessToken) }));
    const rows = isObject(data) ? data['candles'] : null;
    if (!Array.isArray(rows)) throw new KiteError('DATA', 'The answer had no candles');
    const good = rows.every((r) => Array.isArray(r) && typeof r[0] === 'string' && !Number.isNaN(Date.parse(r[0])) && [1, 2, 3, 4, 5].every((i) => typeof r[i] === 'number' && Number.isFinite(r[i]) && r[i] >= 0));
    if (!good) throw new KiteError('DATA', 'A candle was not readable');
    return rows as RawCandle[];
  }
  /**
   * G11: today's circuit limits in rupees, by "exchange:symbol", for up to 500 stocks in one request.
   * A stock without two usable limits is left out, and so is one Kite has nothing about.
   */
  async circuitLimits(ids: string[], accessToken: string): Promise<Map<string, { upper: number; lower: number }>> {
    const data = await this.quotes(ids, accessToken);
    const found = new Map<string, { upper: number; lower: number }>();
    for (const id of ids) {
      const row = data[id];
      if (!isObject(row)) continue;
      const { upper_circuit_limit: upper, lower_circuit_limit: lower } = row;
      if (typeof upper === 'number' && typeof lower === 'number' && Number.isFinite(upper) && lower > 0 && upper > lower) found.set(id, { upper, lower });
    }
    return found;
  }
  /** D105: how much of each was traded today. */
  async volumes(ids: string[], accessToken: string): Promise<Map<string, number>> {
    const data = await this.quotes(ids, accessToken);
    return new Map(ids.flatMap((id): [string, number][] => {
      const row = data[id];
      const volume = isObject(row) ? row['volume'] : null;
      return typeof volume === 'number' && Number.isFinite(volume) && volume >= 0 ? [[id, volume]] : [];
    }));
  }
  private async quotes(ids: string[], accessToken: string): Promise<Record<string, unknown>> {
    const mine = this.quoteTurn;
    this.quoteTurn = mine.then(() => new Promise((r) => setTimeout(r, QUOTE_GAP_MS)));
    await mine;
    const data = await this.http.json(await this.http.send(`/quote?${new URLSearchParams(ids.map((id) => ['i', id]))}`, { headers: this.http.auth(accessToken) }, QUOTE_TIMEOUT_MS));
    if (!isObject(data)) throw new KiteError('DATA', 'The answer had no quotes');
    return data;
  }
}
