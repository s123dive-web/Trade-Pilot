// What an engine keeps, in memory only. For "Paper on historical data" (O16): it knows no file, so it cannot reach the app's records (S11).
import type { Mode } from '../core/types.ts';
import type { SimBookStore } from '../brokers/sim.ts';
import type { BrokerOrder } from '../brokers/types.ts';
import { isLive } from './position.ts';
import type { FeedEvent, JournalKind, JournalRow, NewJournalRow, OrderRecord, Position, Store } from './types.ts';

export class MemoryStore implements Store, SimBookStore {
  private readonly kv = new Map<string, unknown>();
  private readonly rows: JournalRow[] = [];
  private readonly all = new Map<string, Position>();
  private readonly open = new Map<string, Position>();
  private readonly orders = new Map<string, Map<string, OrderRecord>>();

  getKv<T>(key: string): T | null {
    return (this.kv.get(key) as T | undefined) ?? null;
  }
  setKv(key: string, value: unknown): void {
    this.kv.set(key, value);
  }
  delKv(key: string): void {
    this.kv.delete(key);
  }

  addJournal(row: NewJournalRow): JournalRow {
    const full: JournalRow = {
      underlying: null, symbol: null, signal: null, code: null, indicators: null, gates: null, qty: null, entry: null, stop: null, target: null,
      exit: null, gross: null, charges: null, net: null, positionId: null, aiText: null, ...row, id: this.rows.length + 1,
    };
    this.rows.push(full);
    return full;
  }
  updateJournal(id: number, patch: Partial<Pick<JournalRow, 'entry' | 'stop' | 'target' | 'qty' | 'aiText'>>): void {
    Object.assign(this.rows[id - 1] ?? {}, patch);
  }
  journalForPosition(positionId: string, kind: JournalKind): JournalRow | null {
    return this.rows.find((r) => r.positionId === positionId && r.kind === kind) ?? null;
  }
  addEvent(e: Omit<FeedEvent, 'id'>): FeedEvent {
    return { ...e, id: 0 }; // Activity lines are for the Today screen, which does not show this.
  }

  savePosition(p: Position): void {
    this.all.set(p.id, p);
    if (isLive(p)) this.open.set(p.id, p);
    else this.open.delete(p.id);
  }
  positions(_mode: Mode, day?: string): Position[] {
    return [...this.all.values()].filter((p) => day === undefined || p.day === day);
  }
  livePositions(_mode?: Mode): Position[] {
    return [...this.open.values()];
  }
  realised(_mode: Mode, from: { day?: string; closedAt?: number } = {}): number {
    return [...this.all.values()].filter((p) => !isLive(p) && p.day >= (from.day ?? '') && (p.closedAt ?? 0) >= (from.closedAt ?? 0)).reduce((sum, p) => sum + (p.net ?? 0), 0);
  }

  saveOrder(o: OrderRecord): void {
    const list = this.orders.get(o.positionId) ?? new Map<string, OrderRecord>();
    list.set(o.tag, { ...o });
    this.orders.set(o.positionId, list);
  }
  ordersFor(positionId: string): OrderRecord[] {
    return [...(this.orders.get(positionId)?.values() ?? [])];
  }
  loadSimOrders(): BrokerOrder[] {
    return [];
  }
  saveSimOrder(): void {
    // The broker keeps its own book while it runs.
  }
}
