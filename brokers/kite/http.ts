// The one place that talks HTTP to Kite. It knows no addresses: api.ts has the reads, orders.ts has the orders.
import { maskClientId } from '../../core/refusal.ts';

/** TOKEN: log in again. RATE: slow down, or blocked for a moment. NETWORK: no answer, or Kite's side is down. REFUSED: Kite said no. DATA: the answer was not usable. */
export type KiteTrouble = 'TOKEN' | 'RATE' | 'NETWORK' | 'REFUSED' | 'DATA';
export class KiteError extends Error {
  readonly kind: KiteTrouble;
  constructor(kind: KiteTrouble, message: string) {
    super(message);
    this.kind = kind;
  }
}

const TIMEOUT_MS = 15_000;
const SLOW_MS = 2_000;
export const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

export class KiteHttp {
  readonly apiKey: string;
  /** Kite's time minus the steady clock, from the Date header of the newest answer. */
  private kiteAhead: number | null = null;
  private readonly root: string;
  private readonly now: () => number;
  private readonly steady: () => number;

  constructor(o: { root: string; apiKey: string; now: () => number; steady: () => number }) {
    this.now = o.now;
    this.steady = o.steady;
    this.root = o.root;
    this.apiKey = o.apiKey;
  }

  auth(accessToken: string): Record<string, string> {
    return { Authorization: `token ${this.apiKey}:${accessToken}` };
  }
  async send(path: string, init: { method?: string; body?: URLSearchParams; headers?: Record<string, string> }, timeout = TIMEOUT_MS): Promise<Response> {
    let res: Response;
    const asked = this.steady();
    try {
      res = await fetch(this.root + path, { ...init, headers: { 'X-Kite-Version': '3', ...init.headers }, redirect: 'error', signal: AbortSignal.timeout(timeout) });
    } catch {
      // The original error can hold the full address, so it is not passed on (S7).
      throw new KiteError('NETWORK', 'Kite did not answer');
    }
    this.readClock(res, asked);
    if (res.ok) return res;
    const said = (await res.json().catch(() => null)) as { error_type?: string; message?: string } | null;
    const words = typeof said?.message === 'string' ? maskClientId(said.message).slice(0, 500) : `status ${res.status}`;
    if (said?.error_type === 'TokenException') throw new KiteError('TOKEN', words);
    // On a 5xx or a 408 nobody can say whether the request was carried out.
    if (res.status >= 500 || res.status === 408) throw new KiteError('NETWORK', words);
    if (res.status === 429) throw new KiteError('RATE', words);
    // Kite names the kind of every error of its own. A 403 without one comes from the guard in front of Kite, so Kite never saw the request (D97).
    if (res.status === 403 && typeof said?.error_type !== 'string') throw new KiteError('RATE', 'the request was blocked before it reached Kite (status 403)');
    throw new KiteError('REFUSED', words);
  }
  private readClock(res: Response, asked: number): void {
    const said = Date.parse(res.headers.get('date') ?? '');
    const answered = this.steady();
    // A stored copy can carry an old time, and a slow answer says too little about this moment.
    if (Number.isNaN(said) || res.headers.has('age') || answered - asked > SLOW_MS) return;
    this.kiteAhead = said + 500 - (asked + answered) / 2;
  }
  /** How far this computer's clock is ahead of Kite's (below 0: behind), or null. Kite sends whole seconds, so it can be wrong by about a second. */
  clockOffMs(): number | null {
    return this.kiteAhead === null ? null : Math.round(this.now() - (this.steady() + this.kiteAhead));
  }
  async json(res: Response): Promise<unknown> {
    const body = (await res.json().catch(() => null)) as unknown;
    if (!isObject(body) || body['status'] !== 'success') throw new KiteError('DATA', 'Kite sent an answer that was not readable');
    return body['data'];
  }
}
