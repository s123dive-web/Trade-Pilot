// A stand-in for the NSE's feed server on this machine. Its items have the shape read there on 2 Jan 2027; every company is made-up.
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

export const feed = (...items: { title?: string; text?: string; link?: string; at?: string }[]): string =>
  `<?xml version="1.0"?>\n<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">\n<channel><title>NSE News</title><link>https://www.nseindia.com/</link><description>x</description><image><title>Latest</title></image>${items.map((i) => `<item>\n<title>${i.title ?? 'Madeup Limited'}\n</title>${i.link === '' ? '<link/>' : `<link>${i.link ?? 'https://nsearchives.nseindia.com/corporate/MADEUP_22122026100000_Notice.pdf'}</link>`}\n<description>${i.text ?? 'Board Meeting Intimation |Meeting Date: 29-Dec-2026'}</description>\n<pubDate>${i.at ?? '22-Dec-2026 09:30:00'}</pubDate>\n</item>`).join('\n')}</channel><text/></rss>\n`;

export async function mockNse() {
  const state = {
    requests: [] as { path: string; agent: string | undefined }[],
    status: 200,
    board: feed(), announcements: feed(), results: feed(),
    companies: 'SYMBOL,NAME OF COMPANY, SERIES, DATE OF LISTING\nMADEUP,Madeup Limited,EQ,01-JAN-2000\nOTHER,"Other, Sons & Co Limited",EQ,01-JAN-2000\n',
  };
  state.announcements = feed({ text: 'General updates' });
  state.results = feed({ text: 'RELATING TO:First Quarter', at: '21-Dec-2026 10:00:00', link: 'https://www.nseindia.com/x' });
  const server = createServer((req, res) => {
    state.requests.push({ path: req.url!, agent: req.headers['user-agent'] });
    const body = { '/content/RSS/Online_announcements.xml': state.announcements, '/content/RSS/Board_Meetings.xml': state.board, '/content/RSS/Financial_Results.xml': state.results, '/content/equities/EQUITY_L.csv': state.companies }[req.url!];
    res.writeHead(body === undefined ? 404 : state.status, { 'Content-Type': 'text/xml' }).end(body ?? '');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return {
    state, env: { NSE_FEED_ROOT: `http://127.0.0.1:${(server.address() as AddressInfo).port}` },
    close: async () => {
      server.closeAllConnections();
      await new Promise((r) => server.close(r));
    },
  };
}
