// Run by hand, once: npm run telegram-setup. Prints the chat IDs that wrote to the owner's bot, and nothing else.
// This is the only place that reads anything from Telegram (S12). The app itself only sends.
const token = process.env['TELEGRAM_BOT_TOKEN'] ?? '';
if (!token) {
  console.error('TELEGRAM_BOT_TOKEN is empty. Put the token from BotFather in .env first.');
  process.exit(1);
}
const root = process.env['TELEGRAM_API_ROOT'] || 'https://api.telegram.org';
if (root !== 'https://api.telegram.org' && !['localhost', '127.0.0.1'].includes(new URL(root).hostname)) {
  console.error('TELEGRAM_API_ROOT may only point at this machine.');
  process.exit(1);
}
try {
  const res = await fetch(`${root}/bot${token}/getUpdates`, { method: 'POST', signal: AbortSignal.timeout(10_000), redirect: 'error' });
  const body = (await res.json()) as { ok?: unknown; result?: unknown };
  if (body.ok !== true || !Array.isArray(body.result)) throw new Error('no');
  const ids = new Set((body.result as { message?: { chat?: { id?: unknown } } }[]).map((u) => u?.message?.chat?.id).filter((id) => Number.isSafeInteger(id)));
  if (ids.size === 0) {
    console.error('No message found. Open your bot in Telegram, send it any message, then run this again.');
    process.exitCode = 1;
  }
  for (const id of ids) console.log(String(id));
} catch {
  // The fault itself could name the address, and that holds the token (S7).
  console.error('Telegram did not accept the request. Check the token in .env and the internet connection, then run this again.');
  process.exitCode = 1;
}
