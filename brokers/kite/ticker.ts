// Live prices over Kite's WebSocket. Reads only. Byte layout: Kite Connect v3 docs, "WebSocket streaming".
import { WebSocket, type RawData } from 'ws';
import type { Depth } from '../../core/types.ts';

export interface Tick {
  token: number;
  ltp: number;
  /** Best bid and ask in paise. null for an index, or when the side is empty. */
  bid: number | null;
  ask: number | null;
  /** Only in a full packet. */
  bids?: Depth;
  asks?: Depth;
  /** When the exchange made this price, in UTC milliseconds. null when the packet does not say. Whole seconds. */
  madeAt: number | null;
}

const LTP = 8;
const INDEX = [28, 32];
const QUOTE = 44;
const FULL = 184;
/** Where the exchange's own time stands. The other packets have none. */
const TIME_AT: Record<number, number> = { 32: 28, [FULL]: 60 };
const price = (v: number): number | null => (v > 0 ? v : null);
/** Five levels of 12 bytes each: quantity, price, orders. Empty levels are left out. */
const levels = (p: Buffer, from: number): Depth =>
  [0, 1, 2, 3, 4].map((i): [number, number] => [p.readInt32BE(from + i * 12 + 4), p.readInt32BE(from + i * 12)]).filter(([paise, qty]) => paise > 0 && qty > 0);

/** Prices arrive as whole paise. Anything that does not fit the layout is dropped. */
export function parseTicks(buf: Buffer): Tick[] {
  if (buf.length < 4) return []; // one byte is a heartbeat
  const out: Tick[] = [];
  let at = 2;
  for (let n = buf.readUInt16BE(0); n > 0 && at + 2 <= buf.length; n--) {
    const size = buf.readUInt16BE(at);
    const p = buf.subarray(at + 2, at + 2 + size);
    at += 2 + size;
    if (p.length !== size || ![LTP, ...INDEX, QUOTE, FULL].includes(size)) continue;
    const ltp = price(p.readInt32BE(4));
    if (ltp === null) continue;
    const full = size === FULL;
    // Five bids start at byte 64 and five offers at 124.
    const seconds = TIME_AT[size] === undefined ? 0 : p.readInt32BE(TIME_AT[size]);
    out.push({ token: p.readUInt32BE(0), ltp, bid: full ? price(p.readInt32BE(68)) : null, ask: full ? price(p.readInt32BE(128)) : null, ...(full ? { bids: levels(p, 64), asks: levels(p, 124) } : {}), madeAt: seconds > 0 ? seconds * 1000 : null });
  }
  return out;
}

const QUIET_MS = 10_000;
const MAX_WAIT_MS = 30_000;

export interface TickerDeps {
  url: string;
  onTicks: (ticks: Tick[]) => void;
  onStatus: () => void;
  /** The line was refused with a 403. That can be the login, but also a short block, so it has to be checked (D97). */
  onRefused: () => void;
  /** An order changed. Only a hint: the message itself is not used. */
  onOrder: () => void;
}

/** True for Kite's order updates. Every other text message is ignored. */
export function isOrderUpdate(message: string): boolean {
  try {
    return (JSON.parse(message) as { type?: unknown } | null)?.type === 'order';
  } catch {
    return false;
  }
}

export class KiteTicker {
  connected = false;
  private readonly d: TickerDeps;
  private readonly tokens = new Set<number>();
  private socket: WebSocket | null = null;
  private quiet: NodeJS.Timeout | undefined;
  private retry: NodeJS.Timeout | undefined;
  private tries = 0;
  private stopped = false;

  constructor(d: TickerDeps) {
    this.d = d;
    this.open();
  }

  subscribe(tokens: number[]): void {
    const fresh = tokens.filter((t) => !this.tokens.has(t));
    for (const t of fresh) this.tokens.add(t);
    if (this.connected && fresh.length > 0) this.ask(fresh);
  }
  stop(): void {
    this.stopped = true;
    clearTimeout(this.quiet);
    clearTimeout(this.retry);
    this.connected = false;
    this.socket?.removeAllListeners();
    // Closing a socket that is still connecting raises an error event.
    this.socket?.on('error', () => undefined);
    this.socket?.terminate();
  }

  private ask(tokens: number[]): void {
    this.socket!.send(JSON.stringify({ a: 'subscribe', v: tokens }));
    this.socket!.send(JSON.stringify({ a: 'mode', v: ['full', tokens] }));
  }
  private open(): void {
    const socket = new WebSocket(this.d.url, { handshakeTimeout: 10_000, maxPayload: 4 * 1024 * 1024 });
    this.socket = socket;
    socket.on('open', () => {
      this.connected = true;
      this.tries = 0;
      this.heard();
      // After a drop every instrument is asked for again.
      if (this.tokens.size > 0) this.ask([...this.tokens]);
      this.d.onStatus();
    });
    socket.on('message', (data: RawData, binary: boolean) => {
      this.heard();
      if (binary) this.d.onTicks(parseTicks(data as Buffer));
      else if (isOrderUpdate(String(data))) this.d.onOrder();
    });
    socket.on('unexpected-response', (_req, res) => {
      if (res.statusCode === 403) this.d.onRefused();
      socket.terminate();
    });
    socket.on('error', () => undefined); // 'close' follows and handles it
    socket.on('close', () => this.again());
  }
  /** Kite sends a heartbeat about once a second, so 10 quiet seconds mean a dead line. */
  private heard(): void {
    clearTimeout(this.quiet);
    this.quiet = setTimeout(() => this.socket?.terminate(), QUIET_MS);
  }
  private again(): void {
    clearTimeout(this.quiet);
    const was = this.connected;
    this.connected = false;
    if (this.stopped) return;
    if (was) this.d.onStatus();
    clearTimeout(this.retry);
    this.retry = setTimeout(() => this.open(), Math.min(1000 * 2 ** this.tries++, MAX_WAIT_MS));
  }
}
