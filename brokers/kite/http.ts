// The one place that talks HTTP to Kite. It knows no addresses: api.ts has the reads, orders.ts has the orders.

/** TOKEN: log in again. RATE: slow down. NETWORK: no answer, or Kite's side is down. REFUSED: Kite said no. DATA: the answer was not usable. */
export type KiteTrouble = 'TOKEN' | 'RATE' | 'NETWORK' | 'REFUSED' | 'DATA';
export class KiteError extends Error {
  readonly kind: KiteTrouble;
  constructor(kind: KiteTrouble, message: string) {
    super(message);
    this.kind = kind;
  }
}

const TIMEOUT_MS = 15_000;
export const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

export class KiteHttp {
  readonly apiKey: string;
  private readonly root: string;

  constructor(o: { root: string; apiKey: string }) {
    this.root = o.root;
    this.apiKey = o.apiKey;
  }

  auth(accessToken: string): Record<string, string> {
    return { Authorization: `token ${this.apiKey}:${accessToken}` };
  }
  async send(path: string, init: { method?: string; body?: URLSearchParams; headers?: Record<string, string> }, timeout = TIMEOUT_MS): Promise<Response> {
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
    // On a 5xx or a 408 nobody can say whether the request was carried out.
    if (res.status >= 500 || res.status === 408) throw new KiteError('NETWORK', words);
    if (res.status === 429) throw new KiteError('RATE', words);
    throw new KiteError('REFUSED', words);
  }
  async json(res: Response): Promise<unknown> {
    const body = (await res.json().catch(() => null)) as unknown;
    if (!isObject(body) || body['status'] !== 'success') throw new KiteError('DATA', 'Kite sent an answer that was not readable');
    return body['data'];
  }
}
