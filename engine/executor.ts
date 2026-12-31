// O6 Executor. step() looks at the real state of a position's orders and does the next right thing.
// It is safe to call at any time and any number of times, so a restart simply calls it again.
import { randomBytes } from 'node:crypto';
import { pctOf, roundToTick } from '../core/money.ts';
import { exitLevels, opposite, pointLevels, priceLevels } from '../core/sizing.ts';
import { isSessionOpen, istDate } from '../core/time.ts';
import type { Instrument, Quote, Side } from '../core/types.ts';
import { isTerminal, OrderRejected, type Broker, type OrderRequest, type OrderType } from '../brokers/types.ts';
import type { OrderGuard } from './order-guard.ts';
import { OrderCapReached } from './order-guard.ts';
import { fillsOf, isLive, moveTo } from './position.ts';
import type { EngineConfig, ExitReason, OrderRecord, Position, Purpose, Store } from './types.ts';

/** How long an unanswered order may stay missing from the order book before we call it "never arrived". */
const LOOKUP_GRACE_MS = 10_000;
const CANCEL_RETRY_MS = 5_000;
const EXIT_RETRY_MS = 5_000;
/** Wait after a 429 on a stop-loss order, so that a long spell of them does not use up the day's requests. */
const STOP_RETRY_MS = 1_000;
const MAX_STOP_FAILURES = 2;
/** D101: a MARKET exit that is still open is sent again this many times after EXIT_RETRY_MS, and after that at the usual pace. */
const QUICK_MARKET_EXITS = 3;
const MARKET_EXITS: ExitReason[] = ['KILL', 'TIME', 'SWITCH'];

export interface ExecutorDeps {
  store: Store;
  broker: Broker;
  guard: OrderGuard;
  now: () => number;
  quote: (instrumentId: string) => Quote | null;
  cfg: () => EngineConfig;
  isKilled: () => boolean;
  trip: (why: string) => void;
  /** LIVE: how much of this position the broker says we hold. null when it cannot say. */
  held?: (p: Position) => Promise<number | null>;
  /** The broker said no to an order that would open a trade, in these words. */
  onRefused?: (message: string) => void;
  /** Called when a position changes in a way the owner should see. */
  onUpdate: (p: Position, what: 'FILLED' | 'NOT_FILLED' | 'CLOSED' | 'EXITING' | 'NOTE', text?: string) => void;
}

const WORDS: Record<Purpose, string> = { ENTRY: 'entry', STOP: 'stop-loss', EXIT: 'exit' };

export const isOpenOrder = (o: OrderRecord): boolean => o.sendState !== 'FAILED' && !(o.status !== null && isTerminal(o.status));

export const newTag = (): string => `TP${randomBytes(9).toString('hex')}`; // 20 letters and digits

/** Limit price a little through the best price, rounded to the tick on the side that still fills. */
export function limitThrough(side: Side, q: Quote, offsetPct: number, tick: number): number | null {
  const best = side === 'BUY' ? q.ask : q.bid;
  if (!best) return null;
  return side === 'BUY' ? roundToTick(best + pctOf(best, offsetPct), tick, 'up') : Math.max(tick, roundToTick(best - pctOf(best, offsetPct), tick, 'down'));
}

export class Executor {
  private readonly d: ExecutorDeps;
  /** Position ID to the time before which its stop-loss order is not asked for again. */
  private readonly stopWait = new Map<string, number>();

  constructor(d: ExecutorDeps) {
    this.d = d;
  }

  async open(p: Position, limitPaise: number): Promise<Position> {
    this.d.store.savePosition(p);
    await this.submit(p, 'ENTRY', { side: p.side, qty: p.plannedQty, type: 'LIMIT', limitPaise });
    return this.step(p);
  }

  /** Records why we want out. step() does the work. KILL and TIME outrank a softer reason that is still waiting. */
  requestExit(p: Position, reason: ExitReason): Position {
    if (!isLive(p) || p.exitReason === reason) return p;
    if (p.exitReason !== null && !(MARKET_EXITS.includes(reason) && !MARKET_EXITS.includes(p.exitReason))) return p;
    const next = { ...p, exitReason: reason };
    this.d.store.savePosition(next);
    return next;
  }

  async step(start: Position): Promise<Position> {
    let p = start;
    // Each pass does at most one thing. The bound only guards against a bug that never settles.
    for (let i = 0; i < 12 && isLive(p); i += 1) {
      const next = await this.once(p);
      if (next === null) return p;
      p = next;
    }
    return p;
  }

  /** null means there is nothing to do right now. */
  private async once(p: Position): Promise<Position | null> {
    const orders = await this.sync(p);
    const fills = fillsOf(orders);
    if (fills.entryQty !== p.filledQty || fills.exitQty !== p.exitedQty) return this.applyFills(p, orders);

    const entry = orders.find((o) => o.purpose === 'ENTRY');
    const stop = orders.filter((o) => o.purpose === 'STOP').at(-1);
    // Real orders outside market hours would only be refused, so wait for the next session.
    if (p.mode === 'LIVE' && !isSessionOpen(this.d.now()) && (fills.open > 0 || orders.some(isOpenOrder))) return null;
    // Nothing is left to close, so no order may stay behind that could open a new position.
    const leftover = p.filledQty > 0 && fills.open <= 0 ? orders.find((o) => o.purpose !== 'ENTRY' && isOpenOrder(o)) : undefined;
    if (leftover) return this.cancel(p, leftover);
    switch (p.state) {
      case 'ENTRY_PENDING': {
        // Protect whatever has filled before thinking about the rest.
        if (fills.open > 0) {
          const did = await this.protect(p, stop, fills.open, orders);
          if (did) return did;
        }
        if (!entry || !isOpenOrder(entry)) {
          if (fills.entryQty > 0) return this.save(moveTo(p, 'OPEN'));
          const done = this.save({ ...moveTo(p, 'NOT_FILLED'), closedAt: this.d.now() });
          this.d.onUpdate(done, 'NOT_FILLED');
          return done;
        }
        const waited = this.d.now() - entry.createdAt >= this.d.cfg().execution.entry_timeout_seconds * 1000;
        return waited || p.exitReason !== null ? this.cancel(p, entry) : null;
      }
      case 'OPEN': {
        if (fills.open <= 0) return this.close(p, orders);
        if (p.exitReason !== null) {
          // A LIMIT exit needs a price of right now. Without one, keep the stop-loss order until there is (D44).
          if (!MARKET_EXITS.includes(p.exitReason) && (!this.fresh(p) || this.exitLimit(p) === null)) return this.protect(p, stop, fills.open, orders);
          const next = this.save(moveTo(p, 'EXITING'));
          this.d.onUpdate(next, 'EXITING');
          return next;
        }
        if (stop && stop.triggeredAt !== null && isOpenOrder(stop)) {
          const age = this.d.now() - stop.triggeredAt;
          // The price jumped past the limit of the stop-loss order, so it protects nothing any more (D101).
          if (age >= this.timeoutMs() || (age >= EXIT_RETRY_MS && this.leftBehind(p, stop))) return this.requestExit(p, 'STOP');
        }
        return this.protect(p, stop, fills.open, orders);
      }
      case 'EXITING': {
        if (fills.open <= 0) return this.close(p, orders);
        // Order matters (O6): cancel the stop-loss, confirm it is gone, and only then place the exit.
        if (stop && isOpenOrder(stop)) return this.cancel(p, stop);
        const market = MARKET_EXITS.includes(p.exitReason!);
        const exit = orders.filter((o) => o.purpose === 'EXIT').at(-1);
        if (exit && isOpenOrder(exit)) {
          const age = this.d.now() - exit.createdAt;
          // Nothing protects the position while an exit order waits, so do not leave it far from the price (D45).
          // An open MARKET order was stopped by its price protection. A new one starts from the price of now (D101).
          const stuck = exit.type === 'MARKET' && orders.filter((o) => o.purpose === 'EXIT' && o.type === 'MARKET' && o.sendState !== 'FAILED').length <= QUICK_MARKET_EXITS;
          const late = age >= this.timeoutMs() || (age >= EXIT_RETRY_MS && (stuck || this.leftBehind(p, exit)));
          return late || (market && exit.type !== 'MARKET') ? this.cancel(p, exit) : null;
        }
        const refused = exit && (exit.sendState === 'FAILED' || exit.status === 'REJECTED');
        if (refused && this.d.now() - exit.createdAt < EXIT_RETRY_MS) return null;
        const limit = market ? null : this.exitLimit(p);
        if (!market && limit === null) return null;
        // Never sell more than the broker says we hold: the rest would open a new position.
        const qty = Math.min(fills.open, (await this.d.held?.(p)) ?? fills.open);
        if (qty <= 0) return null;
        const side = opposite(p.side);
        const sent = await this.submit(p, 'EXIT', limit === null ? { side, qty, type: 'MARKET' } : { side, qty, type: 'LIMIT', limitPaise: limit });
        return sent ? p : null;
      }
      case 'CLOSED':
      case 'NOT_FILLED':
      case 'UNRESOLVED':
        return null;
    }
  }

  private timeoutMs(): number {
    return this.d.cfg().execution.entry_timeout_seconds * 1000;
  }
  private fresh(p: Position): boolean {
    const q = this.d.quote(p.instrument.id);
    return q !== null && this.d.now() - q.ts < this.d.cfg().gates.max_tick_age_seconds * 1000;
  }
  /** True when the best price has moved past the limit of this order, so it cannot fill where it is. */
  private leftBehind(p: Position, exit: OrderRecord): boolean {
    const q = this.d.quote(p.instrument.id);
    const best = exit.side === 'SELL' ? q?.bid : q?.ask;
    if (!best || exit.limitPaise === null || !this.fresh(p)) return false;
    return exit.side === 'SELL' ? best < exit.limitPaise : best > exit.limitPaise;
  }
  private exitLimit(p: Position): number | null {
    const q = this.d.quote(p.instrument.id);
    return q ? limitThrough(opposite(p.side), q, this.d.cfg().execution.entry_limit_offset_pct, p.instrument.tickPaise) : null;
  }

  private save(p: Position): Position {
    this.d.store.savePosition(p);
    return p;
  }

  private applyFills(p: Position, orders: OrderRecord[]): Position {
    const f = fillsOf(orders);
    const levels = p.byIndex ? pointLevels(f.entryAvg, p.side, p.byIndex.away, p.instrument.tickPaise) : p.byPrice ? priceLevels(f.entryAvg, p.byPrice, p.instrument.tickPaise) : exitLevels(f.entryAvg, p.side, p.stopPct, p.targetPct, p.instrument.tickPaise);
    const next = this.save({
      ...p,
      filledQty: f.entryQty,
      exitedQty: f.exitQty,
      entryPaise: f.entryAvg,
      stopPaise: levels.stop,
      targetPaise: levels.target,
      openedAt: p.openedAt ?? this.d.now(),
      exitPaise: f.exitAvg,
    });
    if (f.entryQty !== p.filledQty) this.d.onUpdate(next, 'FILLED');
    return next;
  }

  /** Makes sure one stop-loss order covers exactly the open quantity. null means it already does. */
  private async protect(p: Position, stop: OrderRecord | undefined, openQty: number, orders: OrderRecord[]): Promise<Position | null> {
    const exec = this.d.cfg().execution;
    const side = opposite(p.side);
    const offset = p.instrument.kind === 'OPTION' ? exec.sl_limit_offset_pct_options : exec.sl_limit_offset_pct_stocks;
    const tick = p.instrument.tickPaise;
    const away = pctOf(p.stopPaise, offset);
    const limitPaise = side === 'SELL' ? Math.max(tick, roundToTick(p.stopPaise - away, tick, 'down')) : roundToTick(p.stopPaise + away, tick, 'up');

    if (stop && isOpenOrder(stop)) {
      if (stop.sendState === 'INTENT' || stop.qty - stop.filled === openQty) return null;
      if (this.d.now() < (this.stopWait.get(p.id) ?? 0)) return null;
      await this.d.guard.before('MODIFY');
      const change = { qty: openQty + stop.filled, triggerPaise: p.stopPaise, limitPaise };
      try {
        await this.d.broker.modifyOrder(stop.orderId!, change);
      } catch (err) {
        this.d.onUpdate(p, 'NOTE', `Changing the stop-loss order failed: ${(err as Error).message}`);
        // Refused for good: replace the order. Not now, or no clear answer: keep the standing order and look again at the next step.
        if (err instanceof OrderRejected && !err.passing) return this.cancel(p, stop);
        this.stopWait.set(p.id, this.d.now() + STOP_RETRY_MS);
        return null;
      }
      this.d.store.saveOrder({ ...stop, ...change });
      return p;
    }
    const failures = orders.filter((o) => o.purpose === 'STOP' && !o.passing && (o.sendState === 'FAILED' || o.status === 'REJECTED')).length;
    if (failures >= MAX_STOP_FAILURES) {
      if (p.exitReason !== null) return null;
      this.d.trip('a stop-loss order could not be placed');
      return this.requestExit(p, 'NO_STOP_ORDER');
    }
    if (this.d.now() < (this.stopWait.get(p.id) ?? 0)) return null;
    await this.submit(p, 'STOP', { side, qty: openQty, type: 'SL', triggerPaise: p.stopPaise, limitPaise });
    if (!this.d.store.ordersFor(p.id).at(-1)?.passing) return p;
    this.stopWait.set(p.id, this.d.now() + STOP_RETRY_MS);
    return null;
  }

  private close(p: Position, orders: OrderRecord[]): Position {
    const lastFill = orders.filter((o) => o.purpose !== 'ENTRY' && o.filled > 0).at(-1);
    const reason: ExitReason = lastFill?.purpose === 'STOP' ? 'STOP' : (p.exitReason ?? 'STOP');
    const done = this.save({ ...moveTo(p, 'CLOSED'), exitReason: reason, closedAt: this.d.now() });
    this.d.onUpdate(done, 'CLOSED');
    return done;
  }

  /** Asks for a cancel and then confirms it. Returns null while it is not confirmed yet. */
  private async cancel(p: Position, o: OrderRecord): Promise<Position | null> {
    if (o.orderId === null) return null; // Still unknown at the broker; sync() is looking it up by tag.
    if (o.cancelAskedAt !== null && this.d.now() - o.cancelAskedAt < CANCEL_RETRY_MS) return null;
    await this.d.guard.before('CANCEL');
    this.d.store.saveOrder({ ...o, cancelAskedAt: this.d.now() });
    try {
      await this.d.broker.cancelOrder(o.orderId);
    } catch {
      // It may have filled at the same moment. The next sync reads the truth.
    }
    return p;
  }

  private async submit(
    p: Position,
    purpose: Purpose,
    spec: { side: Side; qty: number; type: OrderType; limitPaise?: number; triggerPaise?: number },
  ): Promise<boolean> {
    const record: OrderRecord = {
      tag: newTag(), positionId: p.id, mode: p.mode, purpose, sendState: 'INTENT', orderId: null, side: spec.side, qty: spec.qty, type: spec.type,
      limitPaise: spec.limitPaise ?? null, triggerPaise: spec.triggerPaise ?? null, status: null, filled: 0, avgPaise: 0,
      createdAt: this.d.now(), triggeredAt: null, cancelAskedAt: null,
    };
    const fail = (why: string, passing = false): boolean => {
      this.d.store.saveOrder({ ...record, sendState: 'FAILED', ...(passing ? { passing } : {}) });
      this.d.onUpdate(p, 'NOTE', `The ${WORDS[purpose]} order was not placed: ${why}`);
      return false;
    };
    try {
      await this.d.guard.before(purpose);
    } catch (err) {
      if (err instanceof OrderCapReached) return fail(err.message);
      throw err;
    }
    // The kill switch may have been pressed while we waited.
    if (purpose === 'ENTRY' && this.d.isKilled()) return fail('the kill switch is on');

    record.createdAt = this.d.now();
    this.d.store.saveOrder(record); // The tag is on disk before the request leaves.
    const req: OrderRequest = {
      tag: record.tag, instrument: p.instrument as Instrument, side: spec.side, qty: spec.qty, type: spec.type, product: 'MIS', validity: 'DAY',
      ...(spec.limitPaise === undefined ? {} : { limitPaise: spec.limitPaise }),
      ...(spec.triggerPaise === undefined ? {} : { triggerPaise: spec.triggerPaise }),
      ...(spec.type === 'MARKET' ? { marketProtection: -1 as const } : {}),
    };
    try {
      const { orderId } = await this.d.broker.placeOrder(req);
      this.d.store.saveOrder({ ...record, sendState: 'SENT', orderId });
    } catch (err) {
      if (err instanceof OrderRejected) {
        if (purpose === 'ENTRY') this.d.onRefused?.(err.message);
        return fail(err.message, err.passing);
      }
      // Timeout or unknown error: it stays INTENT, and sync() looks it up by tag. Never resend blindly.
      this.d.store.saveOrder({ ...record, unsureAt: this.d.now() });
      this.d.onUpdate(p, 'NOTE', 'No clear answer from the broker. Looking the order up by its tag.');
    }
    return true;
  }

  /** Reads the real state of every unfinished order from the broker. */
  private async sync(p: Position): Promise<OrderRecord[]> {
    const out: OrderRecord[] = [];
    for (const o of this.d.store.ordersFor(p.id)) {
      if (!isOpenOrder(o)) {
        out.push(o);
        continue;
      }
      const seen = o.orderId === null ? await this.d.broker.findByTag(o.tag) : await this.d.broker.getOrder(o.orderId);
      let next = o;
      if (seen) {
        next = {
          ...o, sendState: 'SENT', orderId: seen.id, status: seen.status, filled: seen.filled, avgPaise: seen.avgPaise,
          triggeredAt: o.triggeredAt ?? (o.type === 'SL' && seen.status === 'OPEN' ? this.d.now() : null),
        };
        if (seen.status === 'REJECTED' && seen.message && o.purpose === 'ENTRY') this.d.onRefused?.(seen.message);
        if (seen.status === 'REJECTED' && seen.message) this.d.onUpdate(p, 'NOTE', `The broker rejected the ${WORDS[o.purpose]} order: ${seen.message}`);
      } else if (o.orderId === null && this.d.now() - (o.unsureAt ?? o.createdAt) >= LOOKUP_GRACE_MS) {
        next = { ...o, sendState: 'FAILED' };
      } else if (p.mode === 'LIVE' && istDate(o.createdAt) !== istDate(this.d.now())) {
        // The broker's order book covers one day, and a DAY order does not outlive it.
        next = { ...o, status: 'CANCELLED' };
      }
      if (JSON.stringify(next) !== JSON.stringify(o)) this.d.store.saveOrder(next);
      out.push(next);
    }
    return out;
  }
}
