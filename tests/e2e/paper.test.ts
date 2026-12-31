// P4: the Zerodha login and PAPER in the browser, against the mock Kite server. All prices are made-up.
import { expect, test } from '@playwright/test';
import { niftyCandles, paperServer } from '../fixtures/paper.ts';
import { rulesOf } from '../../core/live-gate.ts';
import { namedText } from '../../core/named.ts';
import { formatRupees } from '../../core/money.ts';
import { fromIst } from '../../core/time.ts';
import { closedPosition } from '../fixtures/live.ts';
import { logIn, noSideScroll, patchState, shot } from './helpers.ts';

let p: Awaited<ReturnType<typeof paperServer>>;
let url: string;
test.beforeEach(async () => {
  p = await paperServer({ at: '13:44' });
  url = await p.listen();
  p.kite.state.redirect = `${url}/kite/callback`;
});
test.afterEach(() => p.close());

test('log in to Zerodha from Connect, then a PAPER trade shows on Today', async ({ page }) => {
  await logIn(page, url);
  await page.getByRole('navigation').getByRole('link', { name: 'Settings' }).click();
  await page.getByRole('button', { name: 'PAPER', exact: true }).click();
  await expect(page.locator('.badge')).toHaveText('PAPER');
  await expect(page.getByText('Log in to Zerodha to start today')).toBeVisible();
  await page.getByRole('navigation').getByRole('link', { name: 'Today' }).click();
  await shot(page, 'paper-needs-login');

  await expect(page.getByRole('button', { name: 'Log in to Zerodha' })).toBeInViewport();
  await page.getByRole('navigation').getByRole('link', { name: 'Connect' }).click();
  await shot(page, 'connect-ready-to-log-in', true);
  await page.getByRole('button', { name: 'Log in to Zerodha' }).click();
  await expect(page.getByText(/Logged in as \*{4}76/)).toBeVisible();
  // The one-time values must not stay in the address bar or the history.
  expect(page.url()).toBe(`${url}/#connect`);
  await expect(page.getByText(/Connected, watching 1 instrument/)).toBeVisible();
  await page.getByRole('button', { name: 'Check the server address' }).click();
  await expect(page.getByText('The server used 203.0.113.7')).toBeVisible();
  await shot(page, 'connect-logged-in', true);

  await page.getByRole('navigation').getByRole('link', { name: 'Today' }).click();
  await expect(page.getByText('No trade is open')).toBeVisible();
  await shot(page, 'paper-watching', true);
  await page.getByRole('navigation').getByRole('link', { name: 'Connect' }).click();

  p.setTime('13:45');
  p.advance(34_000);
  await page.getByRole('navigation').getByRole('link', { name: 'Today' }).click();
  await expect(page.locator('.trades li.open')).toContainText('Bought 32', { timeout: 20_000 });
  await expect(page.getByText('Paper results, not real')).toBeVisible();
  await expect(page.locator('.chart canvas').first()).toBeVisible();
  await shot(page, 'paper-in-trade', true);
  expect(p.kite.writes()).toEqual([]);
});

test('every watched index has its own chart, one at a time on a phone, and a trade puts its chart on top', async ({ page }) => {
  test.setTimeout(60_000);
  const wide = { width: 820, height: 900 };
  const phone = { width: 360, height: 800 };
  p.rt.changeSetting('watchlist', { indices: ['NIFTY', 'BANKNIFTY', 'SENSEX'], stocks: [] });
  // Made-up candles near ₹150 for the contract that the trade buys.
  p.kite.state.candles.set(601, niftyCandles(0.0984));
  await p.rt.switchMode('PAPER');
  await p.zerodhaLogin();
  await logIn(page, url);
  const titles = page.locator('.card h2 b');
  await expect(titles).toHaveText(['NIFTY']);
  await page.setViewportSize(wide);
  await expect(titles).toHaveText(['NIFTY', 'BANKNIFTY', 'SENSEX']);
  await expect(page.locator('.chart')).toHaveCount(3);
  await page.setViewportSize(phone);
  await shot(page, 'paper-three-indices', true);
  p.setTime('13:45');
  p.advance(34_000);
  await expect(titles).toHaveText([/^NIFTY26D29/], { timeout: 20_000 });
  await page.setViewportSize(wide);
  await expect(titles).toHaveText([/^NIFTY26D29/, 'NIFTY', 'BANKNIFTY', 'SENSEX'], { timeout: 20_000 });
  await expect(page.locator('.trades li.open')).toContainText('Open', { timeout: 20_000 });
  await expect(page.getByRole('img', { name: '15-minute candles of NIFTY26D2924000CE with entry, stop and target lines' })).toBeVisible({ timeout: 20_000 });
  expect(await page.locator('.chart.small').count()).toBe(3);
  // The owner's order: the open trade and the session result on top, then every chart on the left, the trade log in the middle, the rest on the right, 33% to 40% to 27% wide.
  await page.setViewportSize({ width: 1440, height: 900 });
  const column = page.locator('.columns > .column');
  await expect(column.nth(0).locator('.chart')).toHaveCount(4);
  await expect(column.nth(1).locator('h2')).toHaveText(['Trade log', 'Activity']);
  await expect(column.nth(2).locator('h2')).toHaveText(['Live flow', 'Watching', 'Agents']);
  const [left, middle, right] = await column.evaluateAll((all) => all.map((el) => (el as unknown as { clientWidth: number }).clientWidth));
  const all = left! + middle! + right!;
  expect([left!, middle!, right!].map((w) => Math.round((w / all) * 100))).toEqual([33, 40, 27]);
  await page.setViewportSize(phone);
  await shot(page, 'paper-three-indices-in-trade', true);
  await page.getByLabel('Chart to show').selectOption('SENSEX');
  await expect(titles).toHaveText(['SENSEX']);
  for (const [width, height] of [[820, 900], [1200, 800], [2560, 1440], [1920, 1080], [1440, 900]] as const) {
    await page.setViewportSize({ width, height });
    // No number of the session result is cut off or runs into the next one.
    expect(await page.locator('.session dd').evaluateAll((all) => all.every((el) => (el as unknown as { scrollWidth: number; clientWidth: number }).scrollWidth <= (el as unknown as { clientWidth: number }).clientWidth))).toBe(true);
    if (![1200, 2560].includes(width)) await shot(page, `paper-three-indices-${width}`, true);
  }
  // The big chart fits the room beside it again after a larger window, so it can shrink as well as grow.
  const height = async () => (await page.locator('.charts .fill').first().boundingBox())!.height;
  const before = await height();
  await page.setViewportSize({ width: 1440, height: 1600 });
  await page.setViewportSize({ width: 820, height: 900 });
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect.poll(height).toBe(before);
});

test('the owner picks which watched stock to see, and the choice is remembered', async ({ page }) => {
  p.kite.state.candles.set(333, niftyCandles(0.4));
  p.rt.changeSetting('watchlist', { indices: ['NIFTY'], stocks: ['MADEUP', 'MADEUP2'] });
  await p.rt.switchMode('PAPER');
  await p.zerodhaLogin();
  await logIn(page, url);
  const titles = page.locator('.card h2 b');
  await expect(page.getByLabel('Chart to show').getByRole('option')).toHaveText(['NIFTY', 'MADEUP', 'MADEUP2']);
  await page.setViewportSize({ width: 820, height: 900 });
  await expect(titles).toHaveText(['NIFTY', 'MADEUP']);
  await page.getByLabel('Stock to show').selectOption('MADEUP2');
  await expect(titles).toHaveText(['NIFTY', 'MADEUP2']);
  await expect(page.getByRole('img', { name: '15-minute candles of MADEUP2' })).toBeVisible();
  await page.reload();
  await expect(titles).toHaveText(['NIFTY', 'MADEUP2']);
  await shot(page, 'paper-stock-picker', true);
  await page.setViewportSize({ width: 1440, height: 900 });
  await shot(page, 'paper-stock-picker-1440', true);
  // A stock that leaves the watchlist gives way to one that is still watched.
  p.rt.changeSetting('watchlist', { indices: ['NIFTY'], stocks: ['MADEUP'] });
  await expect(titles).toHaveText(['NIFTY', 'MADEUP'], { timeout: 10_000 });
  await expect(page.getByLabel('Stock to show')).toHaveCount(0);
});

test('Charts: every watched name has a chart, a trade comes first, and the mouse wheel moves the page', async ({ page }) => {
  test.setTimeout(60_000);
  const stocks = Array.from({ length: 20 }, (_, n) => `MADEUP${n + 1}`);
  p.kite.state.candles.set(601, niftyCandles(0.0984));
  p.rt.changeSetting('watchlist', { indices: ['NIFTY', 'BANKNIFTY', 'SENSEX'], stocks: [] });
  await p.rt.switchMode('PAPER');
  await p.zerodhaLogin();
  // The mock server knows few stocks, so the page gets copies of an index chart under made-up names. The last one has no candles.
  await patchState(page, (s) => {
    const like = s.charts?.find((c) => c.symbol === 'NIFTY');
    return like ? { ...s, stockCharts: stocks.map((symbol, n) => ({ ...like, symbol, candles: n === 19 ? [] : like.candles.slice(0, like.candles.length - n % 3) })) } : s;
  });
  await logIn(page, url);
  await expect(page.locator('.chart')).toHaveCount(1);
  await page.getByRole('navigation').getByRole('link', { name: 'Charts' }).click();
  const cards = page.locator('.grid .card');
  await expect(cards).toHaveCount(23);
  await expect(page.locator('.wall h2')).toHaveText(['Indices 3', 'Stocks 20']);
  // Far charts wait until they are near the screen, and the list of names leads to each of them.
  await expect(page.locator('.grid canvas').first()).toBeVisible();
  await expect(cards.nth(21).locator('canvas')).toHaveCount(0);
  await page.getByRole('list', { name: 'Go to a chart' }).getByRole('button', { name: /^MADEUP19/ }).click();
  await expect(page.getByRole('img', { name: '15-minute candles of MADEUP19' })).toBeInViewport();
  await expect(cards.last()).toContainText('No candles yet');

  p.setTime('13:45');
  p.advance(34_000);
  await expect(page.locator('.wall h2').first()).toHaveText('Trades and indices 4', { timeout: 20_000 });
  await expect(cards.first()).toContainText('NIFTY26D2924000CE');
  await expect(cards.first()).toContainText('in a trade');
  for (const [width, height, columns] of [[320, 640, 1], [360, 800, 1], [820, 900, 2], [1440, 900, 3], [1920, 1080, 4]] as const) {
    await page.setViewportSize({ width, height });
    await noSideScroll(page);
    expect(await page.locator('.grid').last().evaluate((el) => (globalThis as unknown as { getComputedStyle(e: unknown): { gridTemplateColumns: string } }).getComputedStyle(el).gridTemplateColumns.split(' ').length), `${width}`).toBe(columns);
    await page.evaluate('scrollTo(0, 0)');
    if (width !== 320) await shot(page, `charts-${width}`);
  }
  // Every chart once, for the picture of the whole page.
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.evaluate('scrollTo(0, 0)');
  await cards.first().hover();
  await page.mouse.wheel(0, 500);
  await expect.poll(() => page.evaluate<number>('scrollY')).toBeGreaterThan(300);
  for (let n = 0; n < 24; n += 3) await cards.nth(n).scrollIntoViewIfNeeded();
  await expect(page.locator('.grid .chart canvas').first()).toBeVisible();
  await shot(page, 'charts-all-1440', true);
  // Today keeps its own charts, with its own picker.
  await page.setViewportSize({ width: 360, height: 800 });
  await page.getByRole('navigation').getByRole('link', { name: 'Today' }).click();
  await expect(page.locator('.chart')).toHaveCount(1);
  await expect(page.getByLabel('Chart to show')).toBeVisible();
});

test('D83: whatever the number of trades, none is cut by the curve and the page never scrolls sideways', async ({ page }) => {
  test.setTimeout(60_000);
  await p.rt.switchMode('PAPER');
  await p.zerodhaLogin();
  let [open, closed] = [1, 0];
  await patchState(page, (s) => ({
    ...s,
    peak: { paise: 401_234_500, ts: s.now, trades: 19 },
    open: Array.from({ length: open }, (_, n) => ({ id: `made-up-${n}`, symbol: n === 0 ? 'BANKNIFTY26DEC63200CE' : `MADEUP${n}`, direction: 'LONG' as const, side: 'BUY' as const, state: 'OPEN' as const, qty: 1378, entry: 1_220_700, stop: 1_210_000, target: 1_250_000, last: 1_230_000, gross: 0, charges: 9000, net: 1_200_000 - n * 300_000, set: 'default', openedAt: s.now })),
    closed: Array.from({ length: closed }, (_, n) => ({ id: `closed-${n}`, symbol: `MADEUP${n}`, direction: 'LONG' as const, side: 'BUY' as const, qty: 10, entry: 10_000, exit: 11_000, why: 'TARGET', note: null, net: 90_000 - n * 50_000, set: null, openedAt: s.now, closedAt: s.now })),
  }));
  await logIn(page, url);
  for (const [o, c] of [[1, 0], [2, 3], [3, 0], [4, 0], [5, 12], [7, 0], [8, 0], [11, 5], [0, 1], [0, 6]] as const) {
    [open, closed] = [o, c];
    await page.reload();
    await expect(page.locator('.trades li')).toHaveCount(o + c);
    for (const [width, height] of [[320, 640], [360, 800], [820, 900], [1024, 768], [1200, 800], [1440, 900], [1920, 1080]] as const) {
      await page.setViewportSize({ width, height });
      await noSideScroll(page);
      // A point outside a rounded corner does not belong to the shape, so what is found there is not in it.
      const cut = await page.evaluate<string[]>(`[...document.querySelectorAll('.around, .live > .trades')].flatMap((shape) => [...shape.querySelectorAll('strong, .money, .ends span, small, dt')].flatMap((el) => {
        el.scrollIntoView({ block: 'center' });
        const r = el.getBoundingClientRect();
        return [[r.left + 1, r.top + 2], [r.right - 1, r.top + 2], [r.left + 1, r.bottom - 2], [r.right - 1, r.bottom - 2]].some(([x, y]) => !shape.contains(document.elementFromPoint(x, y))) ? [el.textContent] : [];
      }))`);
      expect(cut, `${o} open, ${c} closed, ${width} px`).toEqual([]);
      await page.evaluate('scrollTo(0, 0)');
      if ((o === 11 && [360, 820, 1440, 1920].includes(width)) || (width === 1440 && [1, 2, 3].includes(o)) || (o === 0 && c === 6 && width === 1440)) await shot(page, `today-curves-${o}-${c}-${width}`, o === 11 && width < 1000);
    }
  }
});

test('a login that was not started here ends with a way back', async ({ page }) => {
  await logIn(page, url);
  await page.goto(`${url}/kite/callback?status=success&request_token=${p.kite.newRequestToken()}&state=made-up`);
  await expect(page.getByRole('alert')).toContainText('This login was not started here');
  await shot(page, 'connect-login-failed');
  await page.getByRole('button', { name: 'Back to Connect' }).click();
  await expect(page.getByRole('heading', { name: 'Connect' })).toBeVisible();
});

test('Connect leads all the way to PAPER: log in, start, Today', async ({ page }) => {
  await logIn(page, url);
  await page.getByRole('navigation').getByRole('link', { name: 'Connect' }).click();
  await page.getByRole('button', { name: 'Log in to Zerodha' }).click();
  await expect(page.getByRole('button', { name: 'Start PAPER' })).toBeVisible();
  await shot(page, 'connect-start-paper');
  await page.getByRole('button', { name: 'Start PAPER' }).click();
  await expect(page.locator('.badge')).toHaveText('PAPER');
  await expect(page).toHaveURL(/#today$/);
  expect(p.kite.writes()).toEqual([]);
});

test('D78: with both sets in use, ten open trades and the results say which rules made each trade', async ({ page }) => {
  p.rt.changeSetting('paper', { ...p.rt.getSettings().paper, capital_rupees: 1_000_000, max_daily_loss_pct: 20, max_open_positions: 10, max_trades_per_day: 30 });
  p.rt.changeStrategy('both', undefined);
  await p.rt.switchMode('PAPER');
  await p.zerodhaLogin();
  const tuned = rulesOf({ ...p.rt.strategySets.tuned!.signal, square_off: '15:10' });
  p.db.savePosition(closedPosition(1, '2026-12-22', { net: 120_000, gross: 130_000, charges: 10_000 }));
  p.db.savePosition(closedPosition(2, '2026-12-22', { rules: tuned, net: -80_000, gross: -70_000, charges: 10_000 }));
  const nets = [48_200, -19_851, 17_100, -14_917, 2571, 2570, 96_400, 0, -120_000, 31_000];
  await patchState(page, (s) => ({
    ...s,
    peak: { paise: 1_401_234_500, ts: fromIst('2026-12-22', '13:02'), trades: 119 },
    open: Array.from({ length: 10 }, (_, n) => ({
      id: `made-up-${n}`, symbol: n < 2 ? 'BANKNIFTY26DEC63200CE' : `MADEUP${n}`, direction: 'LONG' as const, side: 'BUY' as const, state: 'OPEN' as const, qty: 130, entry: 10_560, stop: 7920, target: 15_840, last: 11_000,
      gross: 57_200, charges: 9000, net: nets[n]!, set: n % 2 === 0 ? 'default' : 'tuned', openedAt: s.now - 60_000 * n,
    })),
  }));
  await logIn(page, url);
  await expect(page.locator('.trades li.open')).toHaveCount(10);
  await expect(page.locator('.session')).toContainText('Most money in use₹1,40,12,34513:02, 119 trades');
  // Highest result first, and each box still says which rules made its trade.
  const best = nets.map((net, n) => ({ net, n })).sort((a, b) => b.net - a.net);
  await expect(page.locator('.trades li.open .tag.quiet')).toHaveText(best.map(({ n }) => (n % 2 === 0 ? 'default' : 'tuned')));
  await expect(page.locator('.trades li.open strong')).toHaveText(best.map(({ n }) => (n < 2 ? 'BANKNIFTY26DEC63200CE' : `MADEUP${n}`)));
  await expect(page.locator('.live > header').first()).toContainText('10 open trades');
  await expect(page.locator('.live > header').first()).toContainText('+₹430.73');
  // The closed ones are apart from the open ones, marked, and one tap away.
  const closedOnes = page.getByRole('region', { name: 'Closed trades' });
  await expect(closedOnes.getByRole('heading')).toHaveText('2 closed trades');
  await expect(closedOnes.locator('li .tag.exit')).toHaveText(['Closed', 'Closed']);
  await expect(closedOnes.locator('li .big .money')).toHaveText(['+₹1,200.00', '−₹800.00']);
  await page.getByRole('button', { name: '2 closed below' }).click();
  await expect(closedOnes.getByRole('heading')).toBeInViewport();
  await expect(page.getByRole('list', { name: 'Trade log, newest first' })).toContainText('LONG signal by the tuned rules, all gates passed.');
  await shot(page, 'paper-both-sets', true);
  // With lakhs in every place, no number of the session result runs into the next one.
  for (const [width, height] of [[360, 800], [820, 900], [1200, 800], [1920, 1080], [2560, 1440], [1440, 900]] as const) {
    await page.setViewportSize({ width, height });
    expect(await page.locator('.session dd').evaluateAll((all) => all.every((el) => (el as unknown as { scrollWidth: number; clientWidth: number }).scrollWidth <= (el as unknown as { clientWidth: number }).clientWidth)), `${width}`).toBe(true);
  }
  await shot(page, 'paper-both-sets-1440', true);
  // The owner's drawing: the session result top middle, trades on both sides of it and below, and every other section under them.
  const box = async (l: ReturnType<typeof page.locator>) => (await l.boundingBox())!;
  const [session, one, two, last, log] = [await box(page.locator('.around > .first')), await box(page.locator('.trades li').nth(0)), await box(page.locator('.trades li').nth(1)), await box(page.locator('.trades li').nth(9)), await box(page.locator('.columns'))];
  expect(Math.abs(one.y - two.y)).toBeLessThan(1);
  expect(one.y + one.height).toBeLessThan(session.y + session.height);
  expect(one.x + one.width).toBeLessThan(session.x);
  expect(two.x).toBeGreaterThan(session.x + session.width);
  expect(last.y).toBeGreaterThan(session.y + session.height);
  expect(log.y).toBeGreaterThan(last.y + last.height);
  await page.setViewportSize({ width: 1920, height: 1080 });
  await shot(page, 'paper-both-sets-1920');
  await page.setViewportSize({ width: 820, height: 900 });
  await shot(page, 'paper-both-sets-820');
  await page.setViewportSize({ width: 360, height: 800 });
  await page.getByRole('navigation').getByRole('link', { name: 'Results' }).click();
  const split = page.locator('section', { has: page.getByRole('heading', { name: 'By strategy values' }) }).last();
  await expect(split).toContainText('Tuned values');
  await expect(split).toContainText('Default values');
  // D86: a line for all trades and one for each set, the numbers of all three, and wins and losses for each set.
  await expect(page.locator('.curve').first().locator('polyline')).toHaveCount(3);
  await expect(page.locator('.curve').first().locator('.legend3 li')).toHaveText(['All trades+₹400.00', 'Default+₹1,200.00', 'Tuned−₹800.00']);
  await expect(page.getByRole('region', { name: 'Default values' }).first()).toContainText('1 won, 0 lost');
  await expect(page.getByRole('region', { name: 'Tuned values' }).first()).toContainText('0 won, 1 lost');
  await shot(page, 'results-by-set', true);
});

test('O17, D107: every strategy has its own tick, trades on Today and figures on Results', async ({ page }) => {
  p.rt.changeSetting('watchlist', { indices: ['NIFTY', 'BANKNIFTY'], stocks: ['MADEUP'] });
  await p.rt.switchMode('PAPER');
  await p.zerodhaLogin();
  const [text, text2, text3] = p.rt.strategySets.named.map((n) => namedText(n.rules)) as [string, string, string];
  const option = { ...closedPosition(0, '2026-12-22').instrument, symbol: 'NIFTY26D2224000CE', kind: 'OPTION' as const };
  [120_000, -90_000, 60_000].forEach((net, n) => p.db.savePosition(closedPosition(n + 1, '2026-12-22', { net, gross: net + 9000, charges: 9000 })));
  [310_000, -170_000].forEach((net, n) => p.db.savePosition(closedPosition(n + 9, '2026-12-22', { rules: text, instrument: option, underlying: 'NIFTY', net, gross: net + 9000, charges: 9000 })));
  p.db.savePosition(closedPosition(20, '2026-12-22', { rules: text2, instrument: option, underlying: 'NIFTY', net: 80_000, gross: 89_000, charges: 9000 }));
  p.db.savePosition(closedPosition(21, '2026-12-22', { rules: text3, net: -30_000, gross: -21_000, charges: 9000 }));
  await patchState(page, (s) => ({
    ...s,
    open: [{ id: 'made-up', symbol: 'NIFTY26D2224000CE', direction: 'LONG', side: 'BUY', state: 'OPEN', qty: 130, entry: 15_000, stop: 12_500, target: 20_000, last: 15_600, gross: 78_000, charges: 9000, net: 69_000, set: 'Shraddha 1', byIndex: { name: 'NIFTY', stop: 2_398_501, target: 2_406_001, moves: true }, openedAt: s.now }, { id: 'made-up-2', symbol: 'NIFTY26D2223900CE', direction: 'LONG', side: 'BUY', state: 'OPEN', qty: 65, entry: 20_000, stop: 11_000, target: null, last: 21_500, gross: 97_500, charges: 9000, net: 88_500, set: 'Shraddha 2 Jurik', byIndex: { name: 'NIFTY', stop: 2_390_050, target: null, moves: true }, openedAt: s.now }],
  }));
  await logIn(page, url);
  await expect(page.locator('.trades li.open').nth(1)).toContainText('Shraddha 1');
  await expect(page.locator('.trades li.open').nth(1)).toContainText('Closes when NIFTY is at 23,985.01 (stop-loss, moves along with the price) or 24,060.01 (target)');
  await expect(page.locator('.trades li.open').first()).toContainText('Shraddha 2 Jurik');
  await expect(page.locator('.trades li.open').first()).toContainText('23,900.50');
  await shot(page, 'shraddha-today', true);
  await page.setViewportSize({ width: 1440, height: 900 });
  await shot(page, 'shraddha-today-1440');
  await page.setViewportSize({ width: 360, height: 800 });
  await page.getByRole('navigation').getByRole('link', { name: 'Settings' }).click();
  await page.getByRole('button', { name: 'Strategies' }).click();
  const card = page.getByRole('group', { name: 'Strategies that trade' });
  const tick = (name: string) => card.getByRole('checkbox', { name: new RegExp(`^${name}`) });
  await expect(tick('Default')).toBeChecked();
  await expect(tick('Tuned')).not.toBeChecked();
  for (const name of ['Shraddha 1', 'Shraddha 2 Jurik', 'Shraddha 3 Stocks']) await expect(tick(name)).toBeChecked();
  await expect(card.getByRole('status')).toContainText('4 strategies trade now.');
  await tick('Tuned').click();
  await expect(card.getByRole('status')).toContainText('Saved. It counts from the next candle.');
  expect(p.rt.getSettings().strategy).toMatchObject({ both: true, named: ['shraddha-1', 'shraddha-2', 'shraddha-3'] });
  for (const name of ['Default', 'Tuned', 'Shraddha 1']) await expect(tick(name)).toBeChecked();
  await shot(page, 'settings-strategies');
  await shot(page, 'settings-strategies-all', true);
  await page.setViewportSize({ width: 1440, height: 900 });
  await shot(page, 'settings-strategies-1440', true);
  await page.setViewportSize({ width: 360, height: 800 });
  await card.getByRole('button', { name: 'Undo' }).click();
  await expect(tick('Tuned')).not.toBeChecked();
  for (const name of ['Shraddha 2 Jurik', 'Shraddha 3 Stocks']) {
    await tick(name).click();
    await expect(tick(name)).not.toBeChecked();
  }
  await tick('Default').click();
  await expect(tick('Default')).not.toBeChecked();
  await tick('Shraddha 1').click();
  await expect(card.getByRole('alert').or(card.locator('.banner'))).toContainText('At least one strategy has to stay ticked');
  await expect(tick('Shraddha 1')).toBeChecked();
  await expect(page.locator('#set-strategy')).toContainText('only your own strategy opens new trades now');
  await shot(page, 'settings-strategies-refused');
  await tick('Default').click();
  await expect(tick('Default')).toBeChecked();
  await page.getByRole('navigation').getByRole('link', { name: 'Results' }).click();
  await expect(page.locator('.curve').first().locator('.legend3 li')).toHaveText(['All trades+₹2,800.00', 'Default+₹900.00', 'Shraddha 1+₹1,400.00', 'Shraddha 2 Jurik+₹800.00', 'Shraddha 3 Stocks−₹300.00']);
  const mine = page.getByRole('region', { name: 'Shraddha 1' }).first();
  await expect(mine).toContainText('1 won, 1 lost');
  await expect(mine).toContainText('Profit factor1.82');
  await expect(mine).toContainText('Per trade+₹700.00');
  const past = page.getByRole('region', { name: 'Each strategy on past prices' });
  await expect(past).toContainText('Simulated on past prices, not real');
  await expect(past.locator('.versus > section h3')).toHaveText(['Shraddha 1', 'Shraddha 2 Jurik', 'Shraddha 3 Stocks', 'Default values', 'Tuned values']);
  await expect(past.getByRole('region', { name: 'Shraddha 1' })).toContainText('1 Jan 2026 to 29 Dec 2026, 244 market days');
  await expect(past.getByRole('row', { name: /^Won 67 \(36%\) 34/ })).toBeVisible();
  await expect(past.getByRole('row', { name: /^Lost 120 \(64%\)/ })).toBeVisible();
  await expect(past.getByRole('table', { name: 'Shraddha 1, month by month' }).getByRole('row', { name: /Oct 2026 16 12 \(75%\) 4/ })).toBeVisible();
  await expect(past.getByRole('table', { name: /month by month/ })).toHaveCount(3);
  await expect(past.getByRole('table', { name: 'Shraddha 2 Jurik, more figures' }).getByRole('row', { name: 'Best month Jul 2026' })).toBeVisible();
  await expect(past).toContainText('the same program code as PAPER and LIVE');
  const five = page.getByRole('region', { name: 'The last five years', exact: true });
  await expect(page.getByText(/^Stock prices from 2022 to 2025 are adjusted/)).toBeVisible();
  await expect(five).toContainText('Simulated on past prices, not real');
  await expect(five.getByRole('table', { name: 'Net result of each strategy, year by year' }).getByRole('row')).toHaveText(['YearShraddha 1Shraddha 2Shraddha 3', /^2022/, /^2023/, '2024−₹1,56,965+₹66,943−₹3,37,307', /^2025/, /^2026/, /^All five/]);
  await expect(five.getByRole('table', { name: 'Shraddha 1, year by year' }).getByRole('row', { name: /^2023 178 57 32% 0\.63/ })).toBeVisible();
  await expect(five.getByRole('table', { name: 'Shraddha 1, the same month in each year' }).getByRole('row', { name: /^Oct 2 of 5 −34,184 2\/14 / })).toBeVisible();
  await expect(five.getByRole('table', { name: /the same month in each year/ })).toHaveCount(3);
  await expect(five).toContainText('Signals without an option price, so without a trade: 53 in 2022');
  await shot(page, 'shraddha-results', true);
  await page.setViewportSize({ width: 1440, height: 900 });
  await shot(page, 'shraddha-results-1440', true);
});

test('D86: Results shows all trades, the default and the tuned values in one graph, with their wins and losses, at every size', async ({ page }) => {
  const tuned = rulesOf({ ...p.rt.strategySets.tuned!.signal, square_off: '15:10' });
  const other = rulesOf({ ...p.rt.strategySets.tuned!.signal, square_off: '15:10', ema_fast: 7 });
  // Every third trade is an option. RELIANCE ends in CE too, and is a stock.
  const option = (n: number) => n % 3 === 0;
  const stock = closedPosition(0, '2026-12-22').instrument;
  const contract = { ...stock, symbol: 'NIFTY26D2224000CE', kind: 'OPTION' as const };
  const nets = [348_155, -259_020, 121_050, -84_230, 1_339_383, -188_700, 96_400, 0, -1_007_524, 431_000, -152_310, 208_800, 77_150, -298_460, 512_345];
  nets.forEach((net, n) => p.db.savePosition(closedPosition(n + 1, '2026-12-22', { rules: n === 5 ? other : n % 2 === 0 ? tuned : rulesOf({ ...p.rt.strategySets.default.signal, square_off: '15:10' }), net, gross: net + 9000, charges: 9000, ...(option(n) ? { instrument: contract, underlying: 'NIFTY' } : {}) })));
  await p.rt.switchMode('PAPER');
  await logIn(page, url);
  await page.getByRole('navigation').getByRole('link', { name: 'Results' }).click();
  const [all, base, best] = [page.locator('.legend3 .all .money'), page.locator('.legend3 .default .money'), page.locator('.legend3 .tuned .money')];
  const sum = (keep: (n: number) => boolean) => nets.reduce((t, net, n) => t + (keep(n) ? net : 0), 0);
  const words = (v: number) => `${v < 0 ? '−' : '+'}${formatRupees(Math.abs(v))}`;
  const ends = [words(sum(() => true)), words(sum((n) => n % 2 === 1 && n !== 5)), words(sum((n) => n % 2 === 0))];
  await expect(all).toHaveText(ends[0]!);
  await expect(base).toHaveText(ends[1]!);
  await expect(best).toHaveText(ends[2]!);
  // The three lines do not add up when a trade had other values, so the page says so.
  await expect(page.getByText('1 trade made with other values, −₹1,887.00, is only in the line of all trades.')).toBeVisible();
  await expect(page.getByRole('list', { name: 'Trade by trade, newest first' })).toContainText('tuned values');
  // D91: stocks and options apart, equal to the server's own split, and each with its default and tuned values.
  const kinds = p.rt.results().paper.splits.kind;
  for (const [name, kind, is] of [['Stocks', 'STOCK', (n: number) => !option(n)], ['Options', 'OPTION', option]] as const) {
    const part = kinds.find((k) => k.name === kind)!;
    const side = page.getByRole('region', { name, exact: true });
    await expect(side).toContainText(`${name}, ${part.trades} trades`);
    await expect(side).toContainText(`${part.wins} won, `);
    await expect(side.locator('dl').first().locator('dd').first()).toHaveText(words(part.net));
    await expect(side.locator('.sets .default')).toContainText(words(sum((n) => is(n) && n % 2 === 1 && n !== 5)));
    await expect(side.locator('.sets .tuned')).toContainText(words(sum((n) => is(n) && n % 2 === 0)));
    await expect(page.locator(`.legend3 .${name.toLowerCase()} .money`)).toHaveText(words(part.net));
  }
  // Pointing at the start shows where every line began, and leaving shows today's totals again.
  await page.locator('.plot svg').first().hover({ position: { x: 1, y: 60 } });
  await expect(page.locator('.curve').first().locator('.legend3 .money')).toHaveText(['₹0.00', '₹0.00', '₹0.00']);
  await page.mouse.move(0, 0);
  await expect(all).toHaveText(ends[0]!);
  for (const [width, height] of [[1440, 900], [1920, 1080], [1200, 800], [1000, 800], [820, 900], [700, 800], [320, 640], [360, 800]] as const) {
    await page.setViewportSize({ width, height });
    const cut = await page.locator('.versus dd, .versus p, .legend3 li, .plot > span').evaluateAll((els) => els.filter((e) => (e as unknown as { scrollWidth: number; clientWidth: number }).scrollWidth > (e as unknown as { clientWidth: number }).clientWidth + 1).map((e) => e.textContent));
    expect(cut, `${width}`).toEqual([]);
    expect(await page.evaluate('document.documentElement.scrollWidth <= innerWidth'), `${width}`).toBe(true);
    if ([1440, 820, 360].includes(width)) await shot(page, `results-both-sets-${width}`, true);
  }
});

test('Settings takes 50 stocks, and the count stays on one line', async ({ page }) => {
  await logIn(page, url);
  await page.getByRole('navigation').getByRole('link', { name: 'Settings' }).click();
  const card = page.locator('#set-watchlist');
  await card.getByRole('textbox').fill(Array.from({ length: 50 }, (_, n) => `MADE&UP${n}`).join(', '));
  const count = card.locator('.line b');
  await expect(count).toHaveText('50');
  for (const width of [320, 360, 820, 1440]) {
    await page.setViewportSize({ width, height: 800 });
    expect((await count.boundingBox())!.height, `${width}`).toBeLessThan(30);
    await noSideScroll(page);
  }
  await card.getByRole('button', { name: 'Save watchlist' }).click();
  await expect(card.getByText('Saved')).toBeVisible();
});
