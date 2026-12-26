// S9: Kite's order postbacks. A valid one is only a hint to read the order book again.
import { createHash, timingSafeEqual } from 'node:crypto';

/** checksum = SHA-256(order_id + order_timestamp + api_secret). Only Kite and this server know the secret. */
export function validPostback(body: unknown, apiSecret: string): boolean {
  if (typeof body !== 'object' || body === null) return false;
  const { order_id: id, order_timestamp: at, checksum } = body as Record<string, unknown>;
  if (typeof id !== 'string' || !/^\d{1,32}$/.test(id) || typeof at !== 'string' || at.length > 32 || typeof checksum !== 'string' || !/^[0-9a-f]{64}$/.test(checksum)) return false;
  return timingSafeEqual(Buffer.from(checksum, 'hex'), createHash('sha256').update(id + at + apiSecret).digest());
}
