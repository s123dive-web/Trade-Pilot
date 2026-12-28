// O6 self-limits: at most 1 order request a second and 100 a day. Crossing either trips the kill switch.
import { istDate } from '../core/time.ts';
import type { ExecutionConfig } from '../core/types.ts';
import type { Purpose, Store } from './types.ts';

export class OrderCapReached extends Error {}

export interface GuardDeps {
  mode: string;
  store: Pick<Store, 'getKv' | 'setKv'>;
  now: () => number;
  /** Milliseconds that only go up. The gap between requests is measured with it, because the clock of the day can be set back (D51). */
  steady: () => number;
  sleep: (ms: number) => Promise<void>;
  cfg: () => ExecutionConfig;
  trip: (why: string) => void;
}

export class OrderGuard {
  private readonly d: GuardDeps;
  private last = -Infinity;

  constructor(d: GuardDeps) {
    this.d = d;
  }

  private key(): string {
    return `order-requests:${this.d.mode}:${istDate(this.d.now())}`;
  }
  countToday(): number {
    return this.d.store.getKv<number>(this.key()) ?? 0;
  }

  /** Call before every place, modify or cancel request. */
  async before(purpose: Purpose | 'CANCEL' | 'MODIFY'): Promise<void> {
    const cfg = this.d.cfg();
    const gap = 1000 / cfg.max_order_requests_per_second;
    const wait = this.last + gap - this.d.steady();
    if (wait > 0) await this.d.sleep(wait);
    // The simulated REPLAY clock does not move while waiting, so only real modes can cross this.
    if (this.d.mode !== 'REPLAY' && this.d.steady() - this.last < gap - 5) this.d.trip('more than 1 order request in a second');

    const count = this.countToday();
    if (count >= cfg.max_order_requests_per_day) {
      this.d.trip(`the limit of ${cfg.max_order_requests_per_day} order requests a day was reached`);
      // Requests that reduce risk still go through, or the kill switch could not close anything (D8).
      if (purpose === 'ENTRY') throw new OrderCapReached('daily order request limit reached');
    }
    this.d.store.setKv(this.key(), count + 1);
    this.last = this.d.steady();
  }
}
