// A stand-in for api.telegram.org on this machine, written from the Bot API docs. The token and chat ID are made-up at run time.
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

export async function mockTelegram() {
  const token = `${'12345678'}9:${'made-up_'.repeat(5).slice(0, 35)}`;
  const chatId = '987654321';
  const state = {
    sent: [] as { text: string; at: number; body: Record<string, unknown> }[],
    methods: [] as string[],
    /** What sendMessage answers. */
    answer: (_n: number): { status: number; body: unknown } => ({ status: 200, body: { ok: true, result: {} } }),
    hangMs: 0,
    updates: [] as unknown[],
  };
  const server = createServer((req, res) => {
    void (async () => {
      let body = '';
      for await (const chunk of req) body += String(chunk);
      const m = new RegExp(`^/bot${token}/(\\w+)$`).exec(req.url!);
      const send = (status: number, b: unknown) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(typeof b === 'string' ? b : JSON.stringify(b));
      if (!m) return send(401, { ok: false, error_code: 401, description: 'Unauthorized' });
      state.methods.push(m[1]!);
      if (m[1] === 'getUpdates') return send(200, { ok: true, result: state.updates });
      const parsed = JSON.parse(body) as Record<string, unknown>;
      state.sent.push({ text: String(parsed['text']), at: Date.now(), body: parsed });
      const a = state.answer(state.sent.length);
      if (state.hangMs > 0) await new Promise((r) => setTimeout(r, state.hangMs).unref());
      return send(a.status, a.body);
    })();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const root = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    state, token, chatId, root,
    env: { TELEGRAM_BOT_TOKEN: token, TELEGRAM_CHAT_ID: chatId, TELEGRAM_API_ROOT: root },
    texts: () => state.sent.map((s) => s.text),
    close: async () => {
      server.closeAllConnections();
      await new Promise((r) => server.close(r));
    },
  };
}
