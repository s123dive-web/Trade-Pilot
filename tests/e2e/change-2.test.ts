// Change request 2 in the browser: the scan, alerts, filings, the results-day test, the time machine and G12. All names and prices are made-up.
import { expect, test, type Page } from '@playwright/test';
import type { AppState, FilingsPage, JournalPage, Replay, ScanPage } from '../../server/api-types.ts';
import { HEADS, NOT_A_FORECAST, ONLY_STOCKS } from '../../core/timemachine.ts';
import { fromIst } from '../../core/time.ts';
import { mockTelegram } from '../fixtures/mock-telegram.ts';
import { paperServer } from '../fixtures/paper.ts';
import { logIn, noSideScroll, patchState, shot, shotOf } from './helpers.ts';

const closers: (() => Promise<void> | void)[] = [];
test.afterEach(async () => {
  for (const c of closers.splice(0).reverse()) await c();
});
async function start(o: { at?: string; env?: Record<string, string> } = {}) {
  const p = await paperServer({ at: o.at ?? '13:40', ...(o.env ? { env: o.env } : {}) });
  closers.push(p.close);
  return { p, url: await p.listen() };
}
const open = async (page: Page, tab: string) => page.getByRole('navigation').getByRole('link', { name: tab }).click();
const WIDTHS = [320, 360, 430, 720, 820, 1100, 1440, 2560];
async function fits(page: Page, ready: string) {
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 900 });
    await expect(page.getByText(ready).first()).toBeVisible();
    await noSideScroll(page);
  }
  await page.setViewportSize({ width: 360, height: 800 });
}

const RESULT: NonNullable<ScanPage['result']> = {
  ranAt: fromIst('2026-12-21', '15:52'), upTo: '2026-12-21', asked: 203, read: 187, illiquid: 21, short: 2, scanned: 164,
  rows: [
    { symbol: 'MADEUP', close: 150000, tags: ['breakout_20d', 'moved_5d_up'] },
    { symbol: 'SAMPLE-ONE', close: 482515, tags: ['breakout_20d'] },
    { symbol: 'SAMPLETWO', close: 61240, tags: ['bull_flag'] },
    { symbol: 'SAMPLE3', close: 10390, tags: ['oversold', 'moved_5d_down'] },
    { symbol: 'M&MADEUP', close: 331005, tags: ['reclaim_ma20'] },
  ],
};
const PAGE: ScanPage = { state: 'IDLE', progress: null, result: RESULT, old: false, problem: null, loggedIn: true, marketOpen: false };

test('O20: every state of the scan has a next step, and the list fits every width', async ({ page }) => {
  const { url } = await start();
  let now: ScanPage = { ...PAGE, result: null };
  await page.route('**/api/scan', (route) => route.fulfill({ json: now }));
  await logIn(page, url);
  const show = async (next: ScanPage) => {
    now = next;
    await open(page, 'Journal');
    await open(page, 'Scan');
  };
  await open(page, 'Scan');
  await expect(page.getByText('No scan yet')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Scan now' })).toBeInViewport();
  await shot(page, 'scan-never', true);
  await show({ ...PAGE, result: null, loggedIn: false });
  await expect(page.getByRole('link', { name: 'Open Connect' })).toBeVisible();
  await show({ ...PAGE, result: null, marketOpen: true });
  await expect(page.getByRole('button', { name: 'Scan after the close' })).toBeVisible();
  await show({ ...PAGE, state: 'WAITING', marketOpen: true });
  await expect(page.getByText('The market is open. The scan starts by itself after 15:45.')).toBeVisible();
  await show({ ...PAGE, state: 'RUNNING', progress: { read: 121, of: 203 } });
  await expect(page.getByText('121 of 203 stocks read.')).toBeVisible();
  await expect(page.getByRole('button', { name: /^Scan/ })).toHaveCount(0);
  await shot(page, 'scan-running', true);
  await show({ ...PAGE, problem: 'No stock could be read, so the last list stays. The app tries again in 10 minutes.' });
  await expect(page.getByText('The last scan did not finish')).toBeVisible();
  await show({ ...PAGE, result: { ...RESULT, rows: [] } });
  await expect(page.getByText('No stock matched a rule')).toBeVisible();
  await show({ ...PAGE, old: true });
  await expect(page.getByText('old', { exact: true })).toBeVisible();
  await show(PAGE);
  await expect(page.locator('.lead')).toHaveText('5 of 164 F&O stocks matched a rule on closes up to 21 Dec 2026.');
  await expect(page.getByText('A match is a chart that fits a rule. It is not a recommendation, and a scan never trades.')).toBeVisible();
  await expect(page.getByText('Read 187 of 203 stocks (16 failed).')).toBeVisible();
  // S8: no advice, and no result of any trade.
  expect(await page.locator('.scan').innerText()).not.toMatch(/winner|good trade|profit|return/i);
  await expect(page.locator('.scan .groups h2')).toHaveText(['20-day breakout', 'Bull flag', 'Back above the 20-day average', 'Oversold', 'Moved up over 5 days', 'Moved down over 5 days']);
  await fits(page, 'F&O stocks matched');
  await shot(page, 'scan', true);
  await page.setViewportSize({ width: 1440, height: 900 });
  await shot(page, 'scan-laptop');
});

test('O20: "Add to watchlist" uses the watchlist save, with Undo, and is off at 50 stocks', async ({ page }) => {
  const { p, url } = await start();
  await page.route('**/api/scan', (route) => route.fulfill({ json: PAGE }));
  await logIn(page, url);
  await open(page, 'Scan');
  await expect(page.getByText('In your watchlist').first()).toBeVisible();
  await page.getByRole('button', { name: 'Add SAMPLETWO to watchlist' }).click();
  await expect(page.getByRole('button', { name: 'Undo' })).toBeVisible();
  expect(p.rt.getSettings().watchlist.stocks).toEqual(['MADEUP', 'SAMPLETWO']);
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(page.getByRole('button', { name: 'Add SAMPLETWO to watchlist' })).toBeEnabled();
  expect(p.rt.getSettings().watchlist.stocks).toEqual(['MADEUP']);
  p.rt.changeSetting('watchlist', { indices: [], stocks: Array.from({ length: 50 }, (_, i) => `NAME${i}`) });
  await page.reload();
  await expect(page.getByText('The watchlist is full (50)')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Add MADEUP to watchlist' }).first()).toBeDisabled();
});

test('O19: without a bot the card shows the steps, and the switches can be set already', async ({ page }) => {
  const { p, url } = await start();
  await logIn(page, url);
  await open(page, 'Settings');
  const card = page.locator('#set-alerts');
  await expect(card.getByText('Still empty: TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID')).toBeVisible();
  await expect(card.getByRole('button', { name: 'Send a test alert' })).toHaveCount(0);
  await card.getByLabel('PAPER trades').click();
  await expect(card.getByText('Saved', { exact: true })).toBeVisible();
  expect(p.rt.getSettings().alerts.paper_trades).toBe(true);
  await card.getByRole('button', { name: 'Undo' }).click();
  await expect(card.getByLabel('PAPER trades')).not.toBeChecked();
  await shotOf(page, '#set-alerts', 'settings-alerts-not-set-up');
  await fits(page, 'Still empty');
});

test('O19: with a bot, a test alert arrives, and own alerts are checked, added and removed', async ({ page }) => {
  const t = await mockTelegram();
  closers.push(t.close);
  const { p, url } = await start({ env: t.env });
  await p.rt.switchMode('PAPER');
  await p.zerodhaLogin();
  await logIn(page, url);
  await open(page, 'Settings');
  const card = page.locator('#set-alerts');
  await card.getByRole('button', { name: 'Send a test alert' }).click();
  await expect(card.getByText('Sent. Look at Telegram on your phone.')).toBeVisible();
  expect(t.texts().filter((x) => x.includes('Test alert'))).toHaveLength(1);
  // The server says what is wrong, next to the form.
  await card.getByRole('button', { name: 'Add this alert' }).click();
  await expect(card.getByText('Enter a price above 0')).toBeVisible();
  await card.getByLabel('Price (₹)').fill('₹9,500');
  await card.getByRole('button', { name: 'Add this alert' }).click();
  await expect(card.locator('.rules li')).toContainText('MADEUP at or above ₹9,500.00');
  await expect(card.locator('.rules li')).toContainText('Ready.', { timeout: 15_000 });
  await card.getByLabel('Alert me when').selectOption('pct_move');
  await card.getByLabel('Move (%)').fill('3');
  await card.getByRole('button', { name: 'Add this alert' }).click();
  await expect(card.locator('.rules li')).toHaveCount(2);
  await card.getByLabel('Alert me when').selectOption('time');
  await card.getByLabel('Time (IST)').fill('14:30');
  await card.getByRole('button', { name: 'Add this alert' }).click();
  await expect(card.locator('.rules li')).toHaveCount(3);
  await expect(card.getByText('Alerts go through Telegram. They stop when this computer is off, asleep or offline. Activity on this site has everything.')).toBeVisible();
  await shotOf(page, '#set-alerts', 'settings-alerts');
  await card.getByRole('button', { name: 'Remove the alert Every market day at 14:30' }).click();
  await expect(card.locator('.rules li')).toHaveCount(2);
  await card.getByRole('button', { name: 'Undo' }).click();
  await expect(card.locator('.rules li')).toHaveCount(3);
  // The token and the chat ID never reach the browser (S2).
  const sent = JSON.stringify([await (await page.request.get(`${url}/api/alerts`)).text(), await (await page.request.get(`${url}/api/settings`)).text()]);
  expect(sent).not.toContain(t.token);
  expect(sent).not.toContain(t.chatId);
  await fits(page, 'Your own alerts');
  await page.setViewportSize({ width: 1440, height: 900 });
  await shot(page, 'settings-laptop-with-alerts', true);
});

test('O23 and O21: the G12 switch and the results-day test are off, save, and go back', async ({ page }) => {
  const { p, url } = await start();
  await logIn(page, url);
  await open(page, 'Settings');
  const room = page.getByRole('group', { name: 'Room in the daily loss limit' });
  await expect(room.getByRole('checkbox')).not.toBeChecked();
  await room.getByRole('checkbox').click();
  await expect(room.getByText('Saved')).toBeVisible();
  expect(p.rt.getSettings().riskRoom).toEqual({ enabled: true });
  await shotOf(page, '#set-limits', 'settings-risk-room');
  await room.getByRole('button', { name: 'Undo' }).click();
  await expect(room.getByRole('checkbox')).not.toBeChecked();

  const tests = page.locator('#set-tests');
  const switches = tests.getByRole('checkbox');
  await expect(switches).toHaveCount(3);
  await tests.getByLabel(/^Results day/).check();
  await tests.getByLabel(/^VWAP exit/).check();
  await tests.getByRole('button', { name: 'Save PAPER tests' }).click();
  await expect(tests.getByText('Not saved. Fix the marked fields.')).toBeVisible();
  await tests.getByLabel(/^VWAP exit/).uncheck();
  await tests.getByRole('button', { name: 'Save PAPER tests' }).click();
  await expect(tests.getByText('In use: results-day test for stocks')).toBeVisible();
  await shotOf(page, '#set-tests', 'settings-paper-tests-3');
  await tests.getByRole('button', { name: 'Undo' }).click();
  await expect(tests.getByText('In use: no test')).toBeVisible();
  expect(p.rt.getSettings().tests.results_skip_on ?? false).toBe(false);
});

const FILINGS: FilingsPage = {
  items: [
    { id: 'a', ts: fromIst('2026-12-22', '13:20'), symbol: 'MADEUP', tag: 'results', title: 'Madeup Limited', text: 'Board Meeting Intimation <b>to consider</b> financial results | Meeting Date: 22-Dec-2026', link: 'https://nsearchives.nseindia.com/corporate/MADEUP_1.pdf' },
    { id: 'b', ts: fromIst('2026-12-21', '17:45'), symbol: 'MADEUP', tag: 'other', title: 'Madeup Limited', text: 'General updates', link: null },
  ],
  broken: [], readAt: fromIst('2026-12-22', '13:30'), today: ['MADEUP'], known: true, unmatched: [], watched: 1,
};
const DONE: Replay = { state: 'DONE', head: HEADS.STRONGLY_STOP, text: "MADEUP's own last 25 days, replayed 10,000 times from 13:45 to 15:10 (seed 19). Target first 16.6%, stop-loss first 73.4%, neither 10.1%. Of the replays that reached one of them, the target came first in 18%. This trade needs 34% to cover losses and charges.", after: NOT_A_FORECAST };
const trade = (over: Partial<AppState['open'][number]>): AppState['open'][number] => ({
  id: 'x1', symbol: 'MADEUP', direction: 'LONG', side: 'BUY', qty: 32, entry: 150000, stop: 149250, target: 151500, last: 150300, state: 'OPEN', net: 4200, charges: 5400, set: 'default', openedAt: fromIst('2026-12-22', '13:45'), ...over,
} as AppState['open'][number]);

test('O21 and O22: labels, filings and the time machine on Today, Charts and Journal', async ({ page }) => {
  test.setTimeout(60_000);
  const { p, url } = await start();
  await p.rt.switchMode('PAPER');
  await p.zerodhaLogin();
  let filings = FILINGS;
  await page.route('**/api/filings', (route) => route.fulfill({ json: filings }));
  let trades: AppState['open'] = [];
  await patchState(page, (s) => ({ ...s, marks: { MADEUP: { moving: 3.4, results: true } }, open: trades }));
  await logIn(page, url);
  const card = page.locator('.card', { has: page.getByRole('heading', { name: 'Filings for your watchlist' }) });
  await expect(card.getByText('Board Meeting Intimation <b>to consider</b>')).toBeVisible();
  await expect(card.getByRole('link')).toHaveCount(1);
  await expect(page.locator('.watching').getByText('Moving +3.4%')).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('.watching').getByText('Results today')).toBeVisible();
  await card.screenshot({ path: 'docs/screens/today-filings.png' });
  await shot(page, 'today-filings-and-labels', true);
  await open(page, 'Charts');
  await expect(page.locator('#chart-MADEUP').getByText('Moving +3.4%')).toBeVisible();
  await shot(page, 'charts-labels', true);

  filings = { ...FILINGS, items: [], broken: [{ name: 'Board Meetings', since: fromIst('2026-12-22', '10:15'), why: 'the NSE answered 503' }], known: false };
  trades = [trade({ replay: DONE }), trade({ id: 'x2', symbol: 'NIFTY26D2924000CE', replay: { state: 'NOT', text: ONLY_STOCKS } })];
  await open(page, 'Today');
  await expect(card.getByText('Board Meetings: not readable since')).toBeVisible();
  await expect(card.getByRole('link', { name: 'Open NSE’s own page' })).toBeVisible();
  await page.getByText(`Time machine: ${HEADS.STRONGLY_STOP}`).click({ timeout: 15_000 });
  await expect(page.getByText(NOT_A_FORECAST)).toBeVisible();
  await expect(page.getByText(ONLY_STOCKS)).toBeVisible();
  await shot(page, 'today-time-machine', true);
  await fits(page, 'Time machine:');
  await page.setViewportSize({ width: 1440, height: 900 });
  await shot(page, 'today-time-machine-laptop', true);
  await page.setViewportSize({ width: 360, height: 800 });

  await page.route('**/api/journal?*', async (route) => {
    const res = await route.fetch();
    const body = (await res.json()) as JournalPage;
    const row = { id: 9001, ts: fromIst('2026-12-22', '13:45'), day: '2026-12-22', mode: 'PAPER', kind: 'TAKEN', underlying: 'MADEUP', symbol: 'MADEUP', signal: 'LONG', code: null, reason: 'LONG signal, all gates passed.', gates: null, indicators: null, entry: 150000, stop: 149250, target: 151500, exit: null, gross: null, charges: null, net: null, positionId: 'x1', aiText: null };
    await route.fulfill({ json: { ...body, rows: [row, ...body.rows], days: ['2026-12-22'], replays: { x1: DONE } } });
  });
  await open(page, 'Journal');
  await expect(page.getByText(NOT_A_FORECAST)).toBeVisible();
  await shot(page, 'journal-time-machine', true);
  await fits(page, 'Time machine:');
});

test('O21: the sample days show no filings', async ({ page }) => {
  const { url } = await start();
  await logIn(page, url);
  await expect(page.getByText('See how it works')).toBeVisible();
  await expect(page.getByText('Filings for your watchlist')).toHaveCount(0);
});
