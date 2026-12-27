// P4: the Zerodha login and PAPER in the browser, against the mock Kite server. All prices are made-up.
import { expect, test } from '@playwright/test';
import { paperServer } from '../fixtures/paper.ts';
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
  p.advance(4000);
  await page.getByRole('navigation').getByRole('link', { name: 'Today' }).click();
  await expect(page.locator('.trades li.open')).toContainText('Bought 32', { timeout: 10_000 });
  await expect(page.getByText('Paper results, not real')).toBeVisible();
  await expect(page.locator('.chart canvas').first()).toBeVisible();
  await shot(page, 'paper-in-trade', true);
  expect(p.kite.writes()).toEqual([]);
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
