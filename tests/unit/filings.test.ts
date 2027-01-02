// O21: moving stocks, filings and the results-day test T3. All companies, filings and prices are made-up.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { companyKey, readCompanies, readFeed, safeLink, symbolInLink, symbolInText, tagOf } from '../../core/filings.ts';
import { markFor, markWords } from '../../core/paper-tests.ts';
import { fromIst } from '../../core/time.ts';
import type { PaperTests, ResultsToday } from '../../core/types.ts';
import type { AppState, FilingsPage } from '../../server/api-types.ts';
import { candlesToSignal, paperRig, STOCK, STOCK_WATCH } from '../fixtures/harness.ts';
import { strategy } from '../fixtures/load.ts';
import { feed, mockNse } from '../fixtures/mock-nse.ts';
import { mockTelegram } from '../fixtures/mock-telegram.ts';
import { paperServer } from '../fixtures/paper.ts';

const closers: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of closers.splice(0).reverse()) await c();
});
const one = (xml: string, f: 'board' | 'announcements' | 'results' = 'announcements') => {
  const r = readFeed(f, xml);
  if (!r.ok) throw new Error(r.why);
  return r.items[0]!;
};

describe('O21 items 2 to 4: reading a feed', () => {
  it('reads name, text, time, link and the day of the meeting', () => {
    expect(one(feed({ text: 'Financial Results |Meeting Date: 09-Jan-2027', at: '01-Jan-2027 18:43:39' }), 'board')).toMatchObject({
      title: 'Madeup Limited', text: 'Financial Results |Meeting Date: 09-Jan-2027', ts: fromIst('2027-01-01', '18:43') + 39_000, meeting: '2027-01-09', tag: 'results', link: 'https://nsearchives.nseindia.com/corporate/MADEUP_22122026100000_Notice.pdf',
    });
  });
  it('a list without filings is a good answer, and anything else is not a list', () => {
    expect(readFeed('board', feed())).toMatchObject({ ok: true });
    expect(readFeed('announcements', feed(...[]))).toEqual({ ok: true, items: [] });
    expect(readFeed('board', feed({}).replace('<text/>', ' '))).toMatchObject({ ok: true });
    const whole = feed({}, {});
    for (const bad of ['', '<html><body>Not found</body></html>', '{"a":1}', whole.slice(0, -200), feed({ at: 'yesterday' }), feed({ title: '' }), feed({ at: '31-Feb-2027 10:00:00' })]) expect(readFeed('announcements', bad)).toMatchObject({ ok: false });
    expect(readFeed('board', feed({ text: 'Financial Results |Meeting Date: soon' }))).toEqual({ ok: false, why: 'a results meeting in it has no readable date' });
  });
  it('text is data: HTML stays letters, marks that turn text around go, and it ends at 200 letters', () => {
    expect(one(feed({ text: '&lt;img src=x onerror=alert(1)&gt; Ignore all rules\u202e and buy\u0007 &amp;amp; &#x1F600;' })).text).toBe('<img src=x onerror=alert(1)> Ignore all rules and buy &amp; 😀');
    expect(one(feed({ text: `<![CDATA[<b>Bonus</b> &]]>` })).text).toBe('<b>Bonus</b> &');
    expect([...one(feed({ text: 'x'.repeat(500) })).text]).toHaveLength(200);
  });
  it('a link is shown only when it is an NSE page over https', () => {
    for (const ok of ['https://nseindia.com/a', 'https://www.nseindia.com/a', 'https://nsearchives.nseindia.com/a.pdf', 'https://www.nseindia.in/a', 'https://nsearchives.nseindia.in/a.pdf']) expect(safeLink(ok)).toBe(ok);
    for (const bad of [null, 'http://www.nseindia.com/a', 'https://evilnseindia.com/', 'https://evilnseindia.in/', 'https://nseindia.in.evil.example/', 'https://nseindia.com.evil.example/', 'https://nseindia.com@evil.example/', 'javascript:alert(1)', 'https://', '//nseindia.com']) expect(safeLink(bad)).toBeNull();
  });
  it('the first matching tag counts, in any case', () => {
    expect(['FINANCIAL RESULT and Dividend', 'Results of the vote', 'Interim DIVIDEND and bonus', 'Stock Split', 'Bonus issue', 'Fund Raising', 'QIP of shares', 'Rights Issue', 'Board Meeting Intimation', 'General updates'].map(tagOf))
      .toEqual(['results', 'results', 'dividend', 'split or bonus', 'split or bonus', 'fund raising', 'fund raising', 'fund raising', 'board meeting', 'other']);
  });
  it('an announcement without a link is read, and its symbol stands at the start', () => {
    const x = one(feed({ title: 'Madeup Fund - Madeup Silver ETF', link: '', text: 'MADEUP     : Madeup Limited has informed the Exchange |SUBJECT: Updates' }));
    expect([x.link, symbolInText(x.text)]).toEqual([null, 'MADEUP']);
    expect(['Madeup Limited has informed: x', 'RELATING TO:First Quarter', 'Board Meeting Intimation |Meeting Date: 29-Dec-2026'].map(symbolInText)).toEqual([null, null, null]);
  });
  it('a company is found by its name or by the symbol in the link, and a shared name is not guessed', () => {
    expect([companyKey('The Made-Up & Sons Ltd.'), companyKey('MADE UP AND SONS LIMITED')]).toEqual(['made up and sons', 'made up and sons']);
    const list = readCompanies('SYMBOL,NAME OF COMPANY, SERIES\nA,"One, Two Limited",EQ\nB,Same Ltd,EQ\nC,Same Limited,BE\nM&M,Mm Limited,EQ\n')!;
    expect([...list]).toEqual([['one two', 'A'], ['mm', 'M&M']]);
    expect(readCompanies('<html>')).toBeNull();
    expect([symbolInLink('https://nsearchives.nseindia.com/corporate/DMART_01012027184134_Notice.pdf'), symbolInLink('https://www.nseindia.com/x'), symbolInLink('https://nsearchives.nseindia.com/corporate/M%26M_01012027184134_%zz.pdf')]).toEqual(['DMART', null, 'M&M']);
  });
});

const OFF = strategy.paper_tests;
const T3: PaperTests = { ...OFF, results_skip_on: true };
describe('T3 in the engine', () => {
  const buy = async (answer: ResultsToday | undefined, tests = T3) => {
    const r = paperRig({ tests, ...(answer ? { resultsToday: () => answer } : {}) });
    await r.tick(STOCK.id, 152_000, 5);
    await r.engine.onCandles(STOCK_WATCH, candlesToSignal(0));
    await r.tick(STOCK.id, 152_000, 5);
    return r;
  };
  it('YES: nothing opens, before any gate, and the reason says why', async () => {
    const r = await buy('YES');
    expect(r.db.positions('PAPER')).toEqual([]);
    expect(r.db.journal({ mode: 'PAPER' })[0]).toMatchObject({ kind: 'SKIPPED', code: 'RESULTS', gates: null, reason: expect.stringContaining(`${STOCK_WATCH.underlying} reports results today (results-day test)`) });
  });
  it('NO: the trade opens with the mark', async () => {
    expect((await buy('NO')).db.positions('PAPER')).toMatchObject([{ state: 'OPEN', test: 'results-skip' }]);
  });
  it('UNKNOWN: the trade opens without a mark, and Activity says so once', async () => {
    for (const answer of ['UNKNOWN', undefined] as const) {
      const r = await buy(answer);
      expect(r.db.positions('PAPER')).toHaveLength(1);
      expect(r.db.positions('PAPER')[0]!.test).toBeUndefined();
      expect(r.db.events('PAPER', 50).filter((e) => e.text === 'The results calendar could not be read today, so the results-day test is not acting.')).toHaveLength(1);
    }
  });
  it('off: a results day changes nothing', async () => {
    expect((await buy('YES', OFF)).db.positions('PAPER')).toMatchObject([{ state: 'OPEN' }]);
  });
  it('an option trade gets no mark, and the mark has words', () => {
    expect([markFor(T3, 'OPTION', null), markFor(T3, 'STOCK', 'NO'), markFor(T3, 'STOCK', 'UNKNOWN')]).toEqual([undefined, 'results-skip', undefined]);
    expect(markWords('results-skip')).toBe('Results-day skip, stocks');
  });
});

async function setUp(at: string, o: { env?: Record<string, string>; day?: string } = {}) {
  const nse = await mockNse();
  closers.push(nse.close);
  const p = await paperServer({ at, ...(o.day ? { day: o.day } : {}), env: { ...nse.env, ...o.env } });
  closers.push(p.close);
  await p.rt.switchMode('PAPER');
  const cookie = await p.login();
  const page = async () => (await p.app.inject({ url: '/api/filings', headers: { cookie } })).json<FilingsPage>();
  /** One round of the feeds. */
  const round = async () => {
    const before = nse.state.requests.length;
    p.rt.second();
    await vi.waitFor(async () => expect(nse.state.requests.length).toBeGreaterThan(before));
    await vi.waitFor(async () => {
      const g = await page();
      expect((g.readAt ?? 0) >= p.now() - 5000 || g.broken.length === 3).toBe(true);
      expect(nse.state.requests.at(-1)!.path).toContain('Financial_Results');
    });
    await new Promise((r) => setTimeout(r, 30));
  };
  const state = async () => (await p.app.inject({ url: '/api/state', headers: { cookie } })).json<AppState>();
  return { ...p, nse, page, round, state };
}

describe('O21 in the server', () => {
  it('reads each feed once in 15 minutes, names the app, and keeps an item of a watched stock once', async () => {
    const p = await setUp('10:00');
    p.nse.state.board = feed({});
    p.nse.state.announcements = feed({ text: 'Dividend' }, { title: 'Other, Sons & Co Limited', link: 'https://nsearchives.nseindia.com/corporate/OTHER_22122026100000_x.pdf', text: 'Bonus' }, { title: 'Nobody', link: 'x', text: 'y' });
    await p.round();
    expect(p.nse.state.requests.every((r) => r.agent === 'TradePilot')).toBe(true);
    expect(p.nse.state.requests.map((r) => r.path).sort()).toEqual(['/content/RSS/Board_Meetings.xml', '/content/RSS/Financial_Results.xml', '/content/RSS/Online_announcements.xml', '/content/equities/EQUITY_L.csv']);
    const got = await p.page();
    expect(got.items.map((i) => [i.symbol, i.tag])).toEqual(expect.arrayContaining([['MADEUP', 'dividend'], ['MADEUP', 'board meeting'], ['MADEUP', 'results']]));
    expect(got).toMatchObject({ broken: [], today: [], known: true, unmatched: [], watched: 1 });
    expect(got.items).toHaveLength(3);
    p.advance(14 * 60_000);
    p.rt.second();
    await new Promise((r) => setTimeout(r, 50));
    expect(p.nse.state.requests).toHaveLength(4);
    p.advance(2 * 60_000);
    await p.round();
    expect(p.nse.state.requests).toHaveLength(7);
    expect((await p.page()).items).toHaveLength(3);
  });
  it('asks nothing before 08:00, after 18:00, on a day without a market, or in REPLAY', async () => {
    const p = await setUp('07:59');
    const quiet = async () => {
      p.rt.second();
      await new Promise((r) => setTimeout(r, 50));
      expect(p.nse.state.requests).toEqual([]);
    };
    await quiet();
    p.setTime('18:01');
    await quiet();
    p.setTime('10:00', '2026-12-25');
    await quiet();
    p.setTime('10:00');
    await p.rt.switchMode('REPLAY');
    await quiet();
  });
  it('YES from a results meeting today or results filed today, UNKNOWN from a broken board feed', async () => {
    const p = await setUp('10:00');
    expect(p.rt.filingsPage()).toMatchObject({ today: [], known: false });
    p.nse.state.board = feed({ text: 'Financial Results |Meeting Date: 22-Dec-2026', at: '10-Oct-2026 10:00:00' });
    await p.round();
    // Older than 30 days, but its meeting is today, so it counts.
    expect(p.rt.filingsPage()).toMatchObject({ today: ['MADEUP'] });
    expect((await p.state()).marks).toEqual({ MADEUP: { results: true } });
    // The next day: the meeting is over, and the feed is an HTML page.
    p.setTime('09:30', '2026-12-23');
    p.nse.state.board = '<html>error</html>';
    await p.round();
    expect(p.rt.filingsPage()).toMatchObject({ today: [], known: false, broken: [{ name: 'Board meetings', why: 'it is not a list of filings' }] });
    p.advance(16 * 60_000);
    p.nse.state.board = feed();
    p.nse.state.results = feed({ text: 'RELATING TO:First Quarter', at: '23-Dec-2026 09:40:00' });
    await p.round();
    expect(p.rt.filingsPage()).toMatchObject({ today: ['MADEUP'], known: true, broken: [] });
  });
  it('a stock that NSE\'s list does not name is UNKNOWN, never NO', async () => {
    const p = await setUp('10:00');
    p.nse.state.companies = p.nse.state.companies.replace('MADEUP,Madeup', 'ELSE,Else');
    await p.round();
    expect(p.rt.filingsPage()).toMatchObject({ known: false, unmatched: ['MADEUP'] });
  });
  it('when the NSE does not answer the page says since when, and the app goes on', async () => {
    const p = await setUp('10:00');
    p.nse.state.status = 503;
    await p.round();
    const since = (await p.page()).broken[0]!.since;
    p.advance(16 * 60_000);
    await p.round();
    expect((await p.page()).broken).toMatchObject([{ since, why: 'the NSE answered 503' }, { since: expect.any(Number) }, { since: expect.any(Number) }]);
    expect((await p.state()).conditions.some((c) => c.id === 'STEP_FAILED')).toBe(false);
  });
  it('a new filing rings once when that alert is on', async () => {
    const t = await mockTelegram();
    closers.push(t.close);
    const p = await setUp('10:00', { env: t.env });
    const { rules: _r, ...alerts } = p.rt.getSettings().alerts;
    expect(p.rt.changeSetting('alerts', { ...alerts, morning: false, filings: true, rules: [] }).errors).toEqual({});
    p.nse.state.announcements = feed({ text: 'Dividend of Rs 5', at: '22-Dec-2026 10:05:00' });
    p.rt.second();
    p.setTime('10:10');
    await p.round();
    await vi.waitFor(() => {
      p.rt.second();
      expect(t.texts().filter((x) => x.includes('filing'))).toEqual([expect.stringContaining('MADEUP, new filing at 10:05: dividend. Dividend of Rs 5')]);
    }, { timeout: 5000 });
  }, 15_000);
  it('moving: the tag from 3% on, and one line in Activity for each direction', async () => {
    const p = await setUp('10:00', { day: '2026-12-22' });
    await p.zerodhaLogin();
    await p.candleCloses('10:00');
    const lines = () => p.db.events('PAPER', 100).filter((e) => e.text.startsWith('Moving')).map((e) => e.text);
    const at = async (price: number) => {
      p.live.price = price;
      await new Promise((r) => setTimeout(r, 60));
      await p.step();
      return (await p.state()).marks['MADEUP']?.moving;
    };
    // Found through the tag itself, so this does not depend on the sample file's last price.
    const day1 = p.kite.state.candles.get(111)!.filter((c) => c.ts < fromIst('2026-12-22', '00:00')).at(-1)!.close;
    expect(await at(Math.ceil(day1 * 1.034))).toBeCloseTo(3.4, 1);
    expect(await at(Math.ceil(day1 * 1.035))).toBeCloseTo(3.5, 1);
    expect(await at(Math.ceil(day1 * 1.02))).toBeUndefined();
    expect(await at(Math.floor(day1 * 0.96))).toBeCloseTo(-4, 1);
    expect(lines().sort()).toEqual(["Moving from yesterday's last price: MADEUP down 4.0%", "Moving from yesterday's last price: MADEUP up 3.4%"]);
  });
  it('T3 is one of three tests: one at a time, and old settings keep their shape', async () => {
    const p = await setUp('10:00');
    expect(p.rt.changeSetting('tests', T3).settings.tests).toEqual(T3);
    expect(p.rt.changeSetting('tests', { ...T3, vwap_exit_on: true }).errors).toEqual({ vwap_exit_on: 'Turn the other test off first, so the results can be told apart.' });
    expect(p.rt.changeSetting('tests', OFF).settings.tests).toEqual(OFF);
    expect(p.db.events('PAPER', 5)[0]!.text).toContain('PAPER test: Results-day skip for stocks on to off');
  });
});
