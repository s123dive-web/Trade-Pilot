// Today's Zerodha login: starts it, keeps the token encrypted, and deletes it at 06:00 IST (S3, S4).
import { createCipheriv, createDecipheriv, randomBytes, timingSafeEqual } from 'node:crypto';
import { nextSixAm } from '../core/time.ts';
import type { KiteApi } from '../brokers/kite/api.ts';
import type { Store } from '../engine/types.ts';
import { KITE_SESSION_KEY } from './db.ts';
import { hideInLogs, maskId } from './log.ts';

const KEY = KITE_SESSION_KEY;
const LOGIN_MINUTES = 10;
const AAD = Buffer.from('kite-access-token');

export function encrypt(text: string, key: Buffer): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv).setAAD(AAD);
  const body = Buffer.concat([c.update(text, 'utf8'), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), body]).toString('base64');
}
export function decrypt(sealed: string, key: Buffer): string {
  const b = Buffer.from(sealed, 'base64');
  const d = createDecipheriv('aes-256-gcm', key, b.subarray(0, 12), { authTagLength: 16 }).setAAD(AAD);
  d.setAuthTag(b.subarray(12, 28));
  return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8');
}

interface Saved {
  sealed: string;
  userMasked: string;
  expiresAt: number;
}
export interface SessionDeps {
  store: Store;
  api: KiteApi;
  apiSecret: string;
  dataKey: Buffer;
  loginUrl: string;
  now: () => number;
}

export class KiteSession {
  private readonly d: SessionDeps;
  private pending: { state: string; until: number } | null = null;
  private token: string | null = null;

  constructor(d: SessionDeps) {
    this.d = d;
    const saved = this.saved();
    if (!saved) return;
    if (saved.expiresAt <= d.now()) {
      this.forget();
      return;
    }
    try {
      this.token = decrypt(saved.sealed, d.dataKey);
      hideInLogs(this.token);
    } catch {
      this.forget(); // DATA_KEY changed, so the token cannot be read any more
    }
  }

  private saved(): Saved | null {
    return this.d.store.getKv<Saved>(KEY);
  }
  /** null when there is no login, or it has run out. */
  accessToken(): string | null {
    return this.info() ? this.token : null;
  }
  info(): { userMasked: string; expiresAt: number } | null {
    const s = this.saved();
    return this.token && s && s.expiresAt > this.d.now() ? { userMasked: s.userMasked, expiresAt: s.expiresAt } : null;
  }

  /** The owner logs in on Zerodha's own page. This only builds the address of that page. */
  startLogin(): string {
    this.pending = { state: randomBytes(16).toString('hex'), until: this.d.now() + LOGIN_MINUTES * 60_000 };
    const q = new URLSearchParams({ v: '3', api_key: this.d.api.apiKey, redirect_params: new URLSearchParams({ state: this.pending.state }).toString() });
    return `${this.d.loginUrl}?${q}`;
  }
  async finishLogin(requestToken: unknown, state: unknown): Promise<{ ok: true } | { ok: false; why: string }> {
    const p = this.pending;
    this.pending = null; // one use only, right or wrong
    const known = p !== null && p.until > this.d.now() && typeof state === 'string' && state.length === p.state.length && timingSafeEqual(Buffer.from(state), Buffer.from(p.state));
    if (!known) return { ok: false, why: 'This login was not started here, or it took over 10 minutes.' };
    if (typeof requestToken !== 'string' || !/^[A-Za-z0-9]{8,128}$/.test(requestToken)) return { ok: false, why: 'Zerodha sent no usable login token.' };
    hideInLogs(requestToken);
    const { accessToken, userId } = await this.d.api.login(requestToken, this.d.apiSecret);
    hideInLogs(accessToken);
    hideInLogs(userId);
    this.token = accessToken;
    this.d.store.setKv(KEY, { sealed: encrypt(accessToken, this.d.dataKey), userMasked: maskId(userId), expiresAt: nextSixAm(this.d.now()) } satisfies Saved);
    return { ok: true };
  }
  /** True when a login ran out just now. Call often. */
  expire(): boolean {
    const s = this.saved();
    if (!s || s.expiresAt > this.d.now()) return false;
    this.forget();
    return true;
  }
  forget(): void {
    this.token = null;
    this.d.store.delKv(KEY);
  }
}
