// The pipeline: Scanner, Risk Check, Sizer, Executor, Logger, Equity. All work runs one job at a time.
import { randomUUID } from 'node:crypto';
import { computeCharges } from '../core/costs.ts';
import { pickOption } from '../core/contracts.ts';
import { dayLossFloor, runGates, type GateInput } from '../core/gates.ts';
import { toPaise } from '../core/money.ts';
import { exitedText, signalText, skippedText, takenText } from '../core/reasons.ts';
import { scan, type ScanRow } from '../core/signals.ts';
import { entrySide, exitLevels, opposite, sizePosition, stopPct, targetPct } from '../core/sizing.ts';
import { candleClose, istDate, istTime, isSquareOffTime } from '../core/time.ts';
import type { Candle, Direction, Mode, Quote, TradeKind } from '../core/types.ts';
import type { Broker } from '../brokers/types.ts';
import { Executor, limitThrough } from './executor.ts';
import { OrderGuard } from './order-guard.ts';
import { fillsOf, isLive, pnlOf } from './position.ts';
import { AGENTS, type Agent, type AgentState, type AgentStatus, type EngineConfig, type EngineStatus, type ExitReason, type JournalRow, type MarketData, type NewJournalRow, type Position, type Store, type Watch } from './types.ts';

export const KILL_KEY = 'kill';
export interface KillState {
  on: boolean;
  why: string;
  ts: number;
}

export interface EngineDeps {
  mode: Mode;
  store: Store;
  broker: Broker;
  /** Set for simulated brokers: ticks also drive their order book. */
  simTick?: (instrumentId: string, q: Quote) => void;
  market: MarketData;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  cfg: () => EngineConfig;
  status: () => EngineStatus;
  onChange?: () => void;
  onJournal?: (row: JournalRow) => void;
  onError?: (where: string, err: unknown) => void;
}

export class Engine {
  readonly mode: Mode;
  private readonly d: EngineDeps;
  private readonly executor: Executor;
  private readonly guard: OrderGuard;
  private queue: Promise<unknown> = Promise.resolve();
  private readonly agents = Object.fromEntries(AGENTS.map((a) => [a, { state: 'idle', text: 'Waiting', ts: null }])) as Record<Agent, AgentStatus>;
  /** Latest mark price per instrument, for open P&L. */
  private readonly marks = new Map<string, number>();

  constructor(d: EngineDeps) {
    this.d = d;
    this.mode = d.mode;
    const trip = (why: string): void => this.trip(why);
    this.guard = new OrderGuard({ mode: d.mode, store: d.store, now: d.now, sleep: d.sleep, cfg: () => d.cfg().execution, trip });
    this.executor = new Executor({
      store: d.store, broker: d.broker, guard: this.guard, now: d.now, quote: (id) => d.market.quote(id), cfg: d.cfg,
      isKilled: () => this.kill().on, trip, onUpdate: (p, what, text) => this.onPosition(p, what, text),
    });
  }

  // ---- entry points: each one is queued ----

  /** Restart (O6): rebuild from the store and the broker, and make sure every open position has a stop-loss order. */
  recover(): Promise<void> {
    return this.run('recover', async () => {
      const live = this.d.store.livePositions(this.mode);
      for (const p of live) await this.executor.step(p);
      if (live.length > 0) this.say('EXECUTOR', 'ok', `Restarted. Checked ${live.length} open position${live.length === 1 ? '' : 's'} and the stop-loss orders.`);
      if (this.kill().on) await this.flatten('KILL');
    });
  }

  onTick(instrumentId: string, q: Quote): Promise<void> {
    this.marks.set(instrumentId, q.ltp);
    this.d.simTick?.(instrumentId, q);
    if (!this.live().some((p) => p.instrument.id === instrumentId)) return Promise.resolve();
    return this.run('tick', async () => {
      for (const p of this.live().filter((x) => x.instrument.id === instrumentId)) {
        const hit = p.state === 'OPEN' && (p.side === 'BUY' ? q.ltp >= p.targetPaise : q.ltp <= p.targetPaise);
        await this.executor.step(hit ? this.executor.requestExit(p, 'TARGET') : p);
      }
      await this.checkDayLoss();
    });
  }

  onTimer(): Promise<void> {
    if (this.live().length === 0) return Promise.resolve();
    return this.run('timer', async () => {
      if (isSquareOffTime(this.d.now(), this.d.cfg().signal.square_off)) await this.flatten('TIME');
      // Never carried overnight: anything left from an earlier day is closed at the first chance.
      const today = istDate(this.d.now());
      for (const p of this.live()) await this.executor.step(p.day === today ? p : this.executor.requestExit(p, 'TIME'));
      await this.checkDayLoss();
    });
  }

  /** candles: completed candles, oldest first. Only the last one can raise a signal. */
  onCandles(watch: Watch, candles: Candle[]): Promise<void> {
    return this.run('candles', async () => {
      const rows = scan(candles, watch.kind === 'STOCK', this.d.cfg().signal);
      const row = rows.at(-1);
      if (!row) return;
      const at = istTime(row.ts);
      if (row.signal === 'NONE') {
        const warm = row.adx === null || row.emaSlow === null ? 'warming up, not enough candles yet' : 'no signal';
        this.agent('SCANNER', 'ok', `${watch.underlying} ${at} candle: ${warm}`);
        this.d.onChange?.();
        return;
      }
      this.say('SCANNER', 'ok', `${watch.underlying} ${at} candle: ${row.signal} signal`);
      for (const p of this.live()) {
        if (p.underlying === watch.underlying && p.direction !== row.signal) await this.executor.step(this.executor.requestExit(p, 'OPPOSITE_SIGNAL'));
      }
      await this.decide(watch, row.signal, row);
    });
  }

  setKill(on: boolean, why: string): Promise<void> {
    if (on) {
      this.trip(why);
      return this.idle();
    }
    return this.run('kill off', async () => {
      if (!this.kill().on) return;
      this.d.store.setKv(KILL_KEY, { on: false, why, ts: this.d.now() } satisfies KillState);
      this.system('EXECUTOR', 'ok', `Kill switch turned off: ${why}. New entries are allowed again.`, 'KILL');
    });
  }

  /** Resolves when everything queued so far is done. */
  async idle(): Promise<void> {
    let seen;
    do {
      seen = this.queue;
      await seen;
    } while (seen !== this.queue);
  }

  // ---- reads ----

  kill(): KillState {
    return this.d.store.getKv<KillState>(KILL_KEY) ?? { on: false, why: '', ts: 0 };
  }
  agentStatus(): Record<Agent, AgentStatus> {
    return structuredClone(this.agents);
  }
  setAgent(agent: Agent, state: AgentState, text: string): void {
    this.agent(agent, state, text);
  }
  live(): Position[] {
    return this.d.store.livePositions(this.mode);
  }
  /** Net of charges, as if closed at the last price. */
  openPnl(p: Position): { gross: number; charges: number; net: number } {
    const fills = fillsOf(this.d.store.ordersFor(p.id));
    return pnlOf(p, fills, this.marks.get(p.instrument.id) ?? p.entryPaise, this.d.cfg().charges);
  }
  dayPnl(day: string): number {
    return this.d.store.positions(this.mode, day).reduce((sum, p) => sum + (isLive(p) ? this.openPnl(p).net : (p.net ?? 0)), 0);
  }
  orderRequestsToday(): number {
    return this.guard.countToday();
  }

  // ---- pipeline ----

  private async decide(watch: Watch, direction: Direction, row: ScanRow): Promise<void> {
    const { signal: s, gates, limits, execution, charges } = this.d.cfg();
    const why = signalText(direction, row, watch.kind === 'STOCK');
    const indicators = { emaFast: row.emaFast, emaSlow: row.emaSlow, rsi: row.rsi, adx: row.adx, vwap: watch.kind === 'STOCK' ? row.vwap : null, close: row.close };
    const base = { underlying: watch.underlying, signal: direction, indicators };

    let instrument = watch.instrument;
    if (watch.kind === 'INDEX') {
      const spot = this.d.market.quote(watch.instrument.id)?.ltp;
      const pick = spot ? pickOption(this.d.market.options(), watch.underlying, direction, spot, istDate(this.d.now())) : { ok: false as const, reason: `No live price for ${watch.underlying}` };
      if (!pick.ok) return this.skip({ ...base, code: 'CONTRACT', reason: skippedText(why, 'contract choice', pick.reason) }, 'RISK', pick.reason);
      instrument = pick.contract;
    }
    const kind: TradeKind = instrument.kind === 'OPTION' ? 'OPTION' : 'STOCK';
    const side = entrySide(kind, direction);
    const quote = await this.d.market.ensureQuote(instrument);
    const price = quote ? (side === 'BUY' ? quote.ask : quote.bid) : null;
    const slPct = stopPct(limits, kind);
    const tgPct = targetPct(limits, kind);
    const levels = price ? exitLevels(price, side, slPct, tgPct, instrument.tickPaise) : null;
    // D1: Risk Check previews the size with the Sizer's own function, because G7 needs it.
    const size = price
      ? sizePosition({ capitalPaise: toPaise(limits.capital_rupees), riskPerTradePct: limits.risk_per_trade_pct, maxPositionPct: limits.max_position_pct, stopLossPct: slPct, entryPaise: price, lotSize: instrument.lotSize })
      : null;
    const qty = size?.qty ?? 0;

    const now = this.d.now();
    const day = istDate(now);
    const today = this.d.store.positions(this.mode, day).filter((p) => p.state !== 'NOT_FILLED');
    const lastExit = Math.max(-Infinity, ...today.filter((p) => p.underlying === watch.underlying && p.closedAt !== null).map((p) => p.closedAt!));
    const live = this.live();
    const input: GateInput = {
      mode: this.mode, now, kind, killOn: this.kill().on, ...this.d.status(),
      dayPnl: this.dayPnl(day), capitalPaise: toPaise(limits.capital_rupees), maxDailyLossPct: limits.max_daily_loss_pct, dayLossBreached: this.dayLossBreached(day),
      tradesToday: today.length, maxTradesPerDay: limits.max_trades_per_day, openPositions: live.length, maxOpenPositions: limits.max_open_positions,
      busyOnUnderlying: live.some((p) => p.underlying === watch.underlying), lastExitOnUnderlying: Number.isFinite(lastExit) ? lastExit : null,
      quote, qty,
      targetProfit: levels && price ? Math.abs(levels.target - price) * qty : 0,
      estimatedCharges: levels && price && qty > 0 ? computeCharges([{ side, qty, pricePaise: price }, { side: opposite(side), qty, pricePaise: levels.target }], kind, instrument.exchange, charges).total : 0,
      signalCloseTs: candleClose(row.ts), entryFrom: s.entry_from, entryTo: s.entry_to, squareOff: s.square_off,
      marginAvailable: this.mode === 'LIVE' ? await this.d.broker.availableMargin() : null, orderValue: (price ?? 0) * qty,
    };
    const { results, failed } = runGates(input, gates);
    const detail = { ...base, symbol: instrument.symbol, gates: results };
    if (failed) return this.skip({ ...detail, code: failed.id, reason: skippedText(why, `gate ${failed.id}`, failed.detail) }, 'RISK', `${failed.id}: ${failed.detail}`);
    this.say('RISK', 'ok', `${instrument.symbol}: all gates passed`);
    if (qty === 0) return this.skip({ ...detail, code: 'SIZE', reason: skippedText(why, 'the Sizer', 'size below one lot') }, 'SIZER', 'size below one lot');
    this.say('SIZER', 'ok', `${instrument.symbol}: ${qty} (limited by ${size!.limitedBy === 'RISK' ? 'risk per trade' : 'position cap'})`);

    const limit = limitThrough(side, quote!, execution.entry_limit_offset_pct, instrument.tickPaise)!;
    const p: Position = {
      id: randomUUID(), mode: this.mode, day, instrument, underlying: watch.underlying, direction, side, state: 'ENTRY_PENDING',
      plannedQty: qty, filledQty: 0, exitedQty: 0, entryPaise: price!, exitPaise: null, stopPaise: levels!.stop, targetPaise: levels!.target,
      stopPct: slPct, targetPct: tgPct, createdAt: now, openedAt: null, closedAt: null, exitReason: null, gross: null, charges: null, net: null,
    };
    this.marks.set(instrument.id, quote!.ltp);
    this.journal({
      ...detail, kind: 'TAKEN', qty, entry: price, stop: p.stopPaise, target: p.targetPaise, positionId: p.id,
      reason: takenText({ signal: why, side, qty, symbol: instrument.symbol, price: price!, stop: p.stopPaise, target: p.targetPaise }),
    });
    this.say('EXECUTOR', 'working', `${side === 'BUY' ? 'Buy' : 'Sell'} order sent for ${qty} ${instrument.symbol}`);
    await this.executor.open(p, limit);
  }

  private skip(row: Omit<NewJournalRow, 'mode' | 'ts' | 'day' | 'kind'>, by: Agent, text: string): void {
    this.say(by, 'blocked', `${row.symbol ?? row.underlying} skipped. ${text}`);
    this.journal({ ...row, kind: 'SKIPPED' });
  }

  private onPosition(p: Position, what: 'FILLED' | 'NOT_FILLED' | 'CLOSED' | 'EXITING' | 'NOTE', text?: string): void {
    const s = p.instrument.symbol;
    const rupees = (v: number) => (v / 100).toFixed(2);
    switch (what) {
      case 'FILLED': {
        const row = this.d.store.journalForPosition(p.id, 'TAKEN');
        if (row) this.d.store.updateJournal(row.id, { entry: p.entryPaise, stop: p.stopPaise, target: p.targetPaise, qty: p.filledQty });
        return this.say('EXECUTOR', 'ok', `${p.side === 'BUY' ? 'Bought' : 'Sold'} ${p.filledQty} ${s} at ₹${rupees(p.entryPaise)}. Stop ₹${rupees(p.stopPaise)}, target ₹${rupees(p.targetPaise)}`);
      }
      case 'NOT_FILLED':
        this.say('EXECUTOR', 'blocked', `${s} entry was not filled`);
        return this.journal({ kind: 'NOT_FILLED', underlying: p.underlying, symbol: s, signal: p.direction, code: 'ORDER', reason: `The entry order for ${s} was not filled, so there is no trade.`, positionId: p.id });
      case 'EXITING':
        return this.say('EXECUTOR', 'working', `Closing ${s}`);
      case 'NOTE':
        return this.say('EXECUTOR', 'blocked', `${s}: ${text}`);
      case 'CLOSED': {
        const { gross, charges, net } = pnlOf(p, fillsOf(this.d.store.ordersFor(p.id)), 0, this.d.cfg().charges);
        this.d.store.savePosition({ ...p, gross, charges, net });
        this.say('EXECUTOR', 'ok', `Closed ${s} at ₹${rupees(p.exitPaise!)}`);
        this.say('EQUITY', 'ok', `${s} result: net ${net < 0 ? '−' : ''}₹${rupees(Math.abs(net))} after ₹${rupees(charges)} charges`);
        return this.journal({
          kind: 'EXITED', underlying: p.underlying, symbol: s, signal: p.direction, code: p.exitReason, qty: p.filledQty, entry: p.entryPaise, stop: p.stopPaise, target: p.targetPaise,
          exit: p.exitPaise, gross, charges, net, positionId: p.id,
          reason: exitedText({ symbol: s, qty: p.filledQty, exit: p.exitPaise!, reason: p.exitReason!, gross, charges, net }),
        });
      }
    }
  }

  private async flatten(reason: ExitReason): Promise<void> {
    for (const p of this.live()) await this.executor.step(this.executor.requestExit(p, reason));
  }

  private lossKey = (day: string): string => `day-loss:${this.mode}:${day}`;
  dayLossBreached(day: string): boolean {
    return this.d.store.getKv<boolean>(this.lossKey(day)) === true;
  }
  private async checkDayLoss(): Promise<void> {
    const day = istDate(this.d.now());
    const l = this.d.cfg().limits;
    if (!this.dayLossBreached(day)) {
      if (this.dayPnl(day) > dayLossFloor(toPaise(l.capital_rupees), l.max_daily_loss_pct)) return;
      this.d.store.setKv(this.lossKey(day), true);
      this.system('RISK', 'blocked', `The daily loss limit of ${l.max_daily_loss_pct}% was reached. Closing everything. No new trades until the next trading day.`, 'G3');
    }
    await this.flatten('DAILY_LOSS');
  }

  /** Turns the kill switch on at once, then closes everything as the next queued job. */
  private trip(why: string): void {
    if (this.kill().on) return;
    this.d.store.setKv(KILL_KEY, { on: true, why, ts: this.d.now() } satisfies KillState);
    this.system('EXECUTOR', 'blocked', `Kill switch on: ${why}. Pending orders are cancelled, open positions are closed, new entries are blocked.`, 'KILL');
    void this.run('kill', () => this.flatten('KILL'));
  }

  // ---- logger ----

  private journal(row: Omit<NewJournalRow, 'mode' | 'ts' | 'day'>): void {
    const ts = this.d.now();
    const saved = this.d.store.addJournal({ ...row, mode: this.mode, ts, day: istDate(ts) });
    this.agent('LOGGER', 'ok', `Row ${saved.id} written`);
    this.d.onJournal?.(saved);
    this.d.onChange?.();
  }
  private system(agent: Agent, state: AgentState, text: string, code: string): void {
    this.say(agent, state, text);
    this.journal({ kind: 'SYSTEM', reason: text, code });
  }
  private agent(agent: Agent, state: AgentState, text: string): void {
    this.agents[agent] = { state, text, ts: this.d.now() };
  }
  private say(agent: Agent, state: AgentState, text: string): void {
    this.agent(agent, state, text);
    this.d.store.addEvent({ mode: this.mode, ts: this.d.now(), agent, text });
    this.d.onChange?.();
  }

  private run(where: string, job: () => Promise<void>): Promise<void> {
    const next = this.queue.then(job).catch((err: unknown) => {
      this.d.onError?.(where, err);
      this.agent('EXECUTOR', 'blocked', `A step failed and will be tried again: ${(err as Error).message}`);
      this.d.onChange?.();
    });
    this.queue = next;
    return next;
  }
}
