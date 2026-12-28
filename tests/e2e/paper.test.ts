// P4: the Zerodha login and PAPER in the browser, against the mock Kite server. All prices are made-up.
import { expect, test } from '@playwright/test';
import { niftyCandles, paperServer } from '../fixtures/paper.ts';
import { logIn, shot } from './helpers.ts';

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
  // The owner's order: the trade and every chart on the left, the session result in the middle, the rest on the right, 33% to 40% to 27% wide.
  await page.setViewportSize({ width: 1440, height: 900 });
  const column = page.locator('.columns > .column');
  await expect(column.nth(0).locator('.chart')).toHaveCount(4);
  await expect(column.nth(1).locator('h2')).toHaveText(['Session result', 'Trade log', 'Activity']);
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
