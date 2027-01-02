// S7: logs never hold tokens, secrets or the Kite user ID.
const secrets = new Set<string>();

/** Register a value that must never be printed. */
export function hideInLogs(value: string | null | undefined): void {
  if (value && value.length >= 4) secrets.add(value);
}
export function maskId(id: string): string {
  return id.length <= 2 ? '**' : `${'*'.repeat(id.length - 2)}${id.slice(-2)}`;
}
export function scrub(text: string): string {
  let out = text;
  for (const s of secrets) out = out.replaceAll(s, '[hidden]').replaceAll(encodeURIComponent(s), '[hidden]');
  return out
    .replace(/((?:access_token|request_token|api_key|api_secret|checksum|enctoken|user_id)["']?\s*[=:]\s*["']?)[^\s"'&,}]+/gi, '$1[hidden]')
    .replace(/(authorization["']?\s*[:=]\s*["']?(?:token|bearer)\s+)[^\s"',}]+/gi, '$1[hidden]')
    .replace(/\b(?:bot)?\d{8,10}:[A-Za-z0-9_-]{35}(?![A-Za-z0-9_-])/g, '[hidden]')
    .replace(/sk-ant-[A-Za-z0-9_-]+/g, '[hidden]');
}

export function log(where: string, message: string, err?: unknown): void {
  const detail = err === undefined ? '' : ` | ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`;
  process.stdout.write(`${new Date().toISOString()} ${where}: ${scrub(message + detail)}\n`);
}
