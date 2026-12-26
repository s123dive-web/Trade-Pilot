// The one place that talks to the AI provider. Claude by default (O8).
import Anthropic from '@anthropic-ai/sdk';

export interface AiClient {
  ask(o: { model: string; system: string; user: string }): Promise<string>;
  models(): Promise<{ id: string; name: string }[]>;
}

export class ClaudeClient implements AiClient {
  private readonly client: Anthropic;
  constructor(o: { apiKey: string; baseURL?: string }) {
    // No retries by the library: every call must count towards the daily ceiling.
    // The address is set here so that no other setting on the machine can send the key elsewhere.
    this.client = new Anthropic({ apiKey: o.apiKey, maxRetries: 0, timeout: 30_000, baseURL: o.baseURL ?? 'https://api.anthropic.com' });
  }
  async ask(o: { model: string; system: string; user: string }): Promise<string> {
    // Some models think before they answer, and thinking uses the same allowance as the text.
    const res = await this.client.messages.create({ model: o.model, max_tokens: 4000, system: o.system, messages: [{ role: 'user', content: o.user }] });
    if (res.stop_reason !== 'end_turn') throw new Error(`the answer stopped early (${res.stop_reason})`);
    return res.content.map((b) => (b.type === 'text' ? b.text : '')).join('');
  }
  async models(): Promise<{ id: string; name: string }[]> {
    const page = await this.client.models.list({ limit: 100 });
    return page.data.map((m) => ({ id: m.id, name: m.display_name }));
  }
}
