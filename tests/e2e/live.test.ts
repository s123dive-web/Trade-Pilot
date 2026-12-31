// P6: the live switch and a LIVE trade in the browser, on the mock Kite server. No real order can leave this machine. All prices are made-up.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { closedPosition, LIVE_LIMITS, liveServer, STATIC_IP } from '../fixtures/live.ts';
import { logIn, shot } from './helpers.ts';

let p: Awaited<ReturnType<typeof liveServer>>;
let url: string;
test.beforeEach(async () => {
  p = await liveServer({ ready: false });
  url = await p.listen();
});
test.afterEach(() => p.close());

test('O7: seven checks, then the phrase, then a LIVE trade, a mismatch banner, and back to PAPER', async ({ page }) => {
  await logIn(page, url);
  await page.getByRole('navigation').getByRole('link', { name: 'Settings' }).click();
  const card = page.locator('#live-switch');
  await expect(card.getByText('LIVE limits above')).toBeVisible();
  await expect(card.getByRole('button', { name: 'Switch to LIVE' })).toHaveCount(0);
  await card.scrollIntoViewIfNeeded();
  await shot(page, 'live-gate-blocked');

  // The owner's part. Looking at the PAPER results happens in the browser.
  p.rt.changeSetting('live', LIVE_LIMITS);
  p.rt.changeSetting('server', { static_ip: STATIC_IP });
  await p.rt.checkIp();
  await p.zerodhaLogin();
  expect(p.rt.liveInfo().checks.filter((c) => !c.pass).map((c) => c.id)).toEqual(['L4', 'L7']);
  await page.getByRole('navigation').getByRole('link', { name: 'Results' }).click();
  await expect(page.getByText('Longest losing run')).toBeVisible();
  // Being on the page is not enough: the figures must have been on the screen.
  await page.waitForTimeout(300);
  expect(p.rt.liveInfo().ready).toBe(false);
  await page.getByText('Longest losing run').scrollIntoViewIfNeeded();
  await page.getByText('Deepest fall from a high').scrollIntoViewIfNeeded();
  await expect.poll(() => p.rt.liveInfo().ready).toBe(true);

  await page.getByRole('navigation').getByRole('link', { name: 'Settings' }).click();
  const go = card.getByRole('button', { name: 'Switch to LIVE' });
  await expect(go).toBeDisabled();
  await card.getByLabel('Type TRADE REAL MONEY').fill('trade real money');
  await expect(go).toBeDisabled();
  await card.getByLabel('Type TRADE REAL MONEY').fill('TRADE REAL MONEY');
  await expect(go).toBeEnabled();
  await go.scrollIntoViewIfNeeded();
  await shot(page, 'live-gate-ready');
  await go.click();
  await expect(page.locator('.badge')).toHaveText('LIVE');
  await expect(card.getByRole('button', { name: 'Go back to PAPER' })).toBeVisible();

  await page.getByRole('navigation').getByRole('link', { name: 'Today' }).click();
  await expect.poll(() => p.kite.subscribed.get(111)).toBe('full');
  p.setTime('13:45');
  p.advance(34_000);
  await expect(page.locator('.trades li.open')).toContainText('Bought 32', { timeout: 20_000 });
  await expect(page.getByText('Real money', { exact: true })).toBeVisible();
  await expect.poll(() => p.kite.state.orders.map((o) => `${o.order_type} ${o.status}`)).toEqual(['LIMIT COMPLETE', 'SL TRIGGER PENDING']);
  await shot(page, 'live-in-trade', true);

  p.kite.state.extraPositions = [{ exchange: 'NSE', tradingsymbol: 'MADEUP', product: 'MIS', quantity: 8 }];
  await new Promise((r) => setTimeout(r, 1200));
  p.advance(60_000);
  await expect(page.getByRole('alert').filter({ hasText: 'TradePilot and Zerodha do not agree' })).toContainText('TradePilot 32, Zerodha 40', { timeout: 10_000 });
  await shot(page, 'live-mismatch');
  p.kite.state.extraPositions = [];
  await page.getByRole('button', { name: 'Kill switch', exact: true }).click();
  await expect.poll(() => p.kite.state.orders.map((o) => o.status), { timeout: 10_000 }).toEqual(['COMPLETE', 'CANCELLED', 'COMPLETE']);

  await page.getByRole('navigation').getByRole('link', { name: 'Settings' }).click();
  await card.getByRole('button', { name: 'Go back to PAPER' }).click();
  await expect(page.locator('.badge')).toHaveText('PAPER');
});

test('D94: with a PAPER trade open, the card says how many it closes, and one tap closes it and starts LIVE', async ({ page }) => {
  await p.close();
  p = await liveServer({ history: [1, 0] });
  p.rt.changeSetting('live', { ...LIVE_LIMITS, capital_rupees: 50_000 });
  url = await p.listen();
  await p.rt.switchMode('PAPER');
  await p.step();
  await expect.poll(() => p.kite.subscribed.get(111)).toBe('full');
  await p.candleCloses('13:45');
  await expect.poll(() => p.rt.state().open.map((x) => x.state)).toEqual(['OPEN']);
  await logIn(page, url);
  await page.getByRole('navigation').getByRole('link', { name: 'Settings' }).click();
  const card = page.locator('#live-switch');
  await expect(card.getByText('1 PAPER trade is open.')).toBeVisible();
  await expect(card.getByText('PAPER has not shown that these rules make money')).toBeVisible();
  await card.getByLabel('Type TRADE REAL MONEY').fill('TRADE REAL MONEY');
  const go = card.getByRole('button', { name: 'Close 1 PAPER trade and switch to LIVE' });
  await go.scrollIntoViewIfNeeded();
  await shot(page, 'live-closes-paper');
  await go.click();
  await expect(page.locator('.badge')).toHaveText('LIVE', { timeout: 20_000 });
  expect(p.db.positions('PAPER').find((x) => x.exitReason === 'SWITCH')).toMatchObject({ state: 'CLOSED' });
  expect(p.kite.orderCalls()).toEqual([]);
});

test('D95: a refusal because of the account shows a banner that says what to do', async ({ page }) => {
  await p.close();
  p = await liveServer();
  p.kite.state.orderTrouble = (m) => (m === 'POST' ? { status: 400, error_type: 'InputException', message: 'Your account is marked dormant (made-up)' } : null);
  url = await p.listen();
  expect(await p.goLive()).toEqual({ ok: true });
  await p.step();
  await expect.poll(() => p.kite.subscribed.get(111)).toBe('full');
  await p.candleCloses('13:45');
  await logIn(page, url);
  await expect(page.getByRole('alert').filter({ hasText: 'Zerodha refused an order because of your account' })).toContainText('LIVE sends no new orders today', { timeout: 10_000 });
  await shot(page, 'live-account-refused');
});

test('D57: LIVE limits get stricter but not looser while LIVE is on, and the weekly loss limit shows on Today', async ({ page }) => {
  await p.close();
  const dir = mkdtempSync(join(tmpdir(), 'tp-backup-'));
  p = await liveServer({ backupDir: dir });
  url = await p.listen();
  p.db.savePosition(closedPosition(1, '2026-12-21', { mode: 'LIVE', net: -1_600_000 }));
  expect(await p.goLive()).toEqual({ ok: true });
  await logIn(page, url);
  await expect(page.getByText('Weekly loss limit reached')).toBeVisible();
  await shot(page, 'live-week-loss');
  await page.getByRole('navigation').getByRole('link', { name: 'Settings' }).click();
  const card = page.locator('.card', { hasText: 'No defaults: enter your own' });
  await card.getByLabel('Weekly loss limit').fill('50');
  await card.getByLabel('Total loss limit').fill('10');
  await card.getByRole('button', { name: 'Save LIVE limits' }).click();
  await expect(card.getByText('Cannot be raised while LIVE is on. Enter 8 or less')).toBeVisible();
  await card.getByLabel('Largest position').scrollIntoViewIfNeeded();
  await shot(page, 'live-limits-refused');
  await card.getByLabel('Weekly loss limit').fill('6');
  await card.getByRole('button', { name: 'Save LIVE limits' }).click();
  await expect(card.getByText('Saved', { exact: true })).toBeVisible();
  expect(p.rt.getSettings().live).toMatchObject({ max_weekly_loss_pct: 6, max_total_loss_pct: 10 });
  await page.getByRole('navigation').getByRole('link', { name: 'Connect' }).click();
  await expect(page.getByText('Daily copy: ready')).toBeVisible();
  await page.getByText(dir).evaluate((e, d) => (e.innerHTML = e.innerHTML.replace(d, 'data/backups')), dir); // the picture shows the usual folder
  await shot(page, 'connect-backup', true);
  rmSync(dir, { recursive: true });
});
