// P3: every screen and every state at 360 x 800, on the real server with made-up sample data.
import { expect, test } from '@playwright/test';
import type { AppState, Condition, JournalPage, JournalRow } from '../../server/api-types.ts';
import { testServer } from '../fixtures/server.ts';
import { logIn, noSideScroll, patchState, shot } from './helpers.ts';

let server: Awaited<ReturnType<typeof testServer>>;
let url: string;
test.beforeEach(async () => {
  server = await testServer({ env: { REPLAY_STEP_MS: '40' } });
  url = await server.listen();
});
test.afterEach(() => server.close());

const playAll = async (page: import('@playwright/test').Page) => {
  await page.getByRole('button', { name: 'Play the 3 sample days' }).click();
  await expect(page.getByText('75 of 75 candles')).toBeVisible({ timeout: 20_000 });
};

test('login: a wrong password says so, the right one opens Today', async ({ page }) => {
  await page.goto(url);
  await page.getByLabel('TradePilot password').fill('wrong');
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page.getByRole('alert')).toHaveText('Wrong password.');
  await shot(page, 'login');
  await logIn(page, url);
  await expect(page.getByText('No candles yet')).toBeVisible();
  await shot(page, 'today-empty');
});

test('O1.3: the three sample days play end to end, and every journal row has a reason', async ({ page }) => {
  await logIn(page, url);
  await page.getByRole('button', { name: 'Play the 3 sample days' }).click();
  await expect(page.locator('.trades li.open')).toBeVisible({ timeout: 20_000 });
  await shot(page, 'today-in-trade');
  await expect(page.getByText('75 of 75 candles')).toBeVisible({ timeout: 20_000 });
  const log = page.getByRole('list', { name: 'Trade log, newest first' }).getByRole('listitem');
  await expect(log).toHaveCount(6);
  await expect(log.first()).toContainText(/15:10.*EXIT.*₹344\.69.*because it was 15:10/);
  await expect(log.last()).toContainText(/13:45.*ENTER.*Bought 32 at ₹1,524\.07\. LONG signal, all gates passed/);
  await expect(page.locator('.counts')).toHaveText('Signals3Blocked0Journal6 rowsLast trade−₹345');
  await expect(page.locator('.session')).toHaveText(/Result after charges−₹207\.47Start₹2,00,000\.00Now, closed trades₹1,99,792\.53/);
  await expect(page.locator('.doing')).toContainText('finished');
  await expect(page.locator('.agents li')).toHaveCount(7);
  await expect(page.getByText('Made-up sample data').first()).toBeVisible();
  await shot(page, 'today-replay-done', true);

  await page.getByRole('navigation').getByRole('link', { name: 'Journal' }).click();
  const rows = page.locator('.journal > li');
  await expect(rows.first()).toBeVisible();
  const reasons = await rows.locator('.why').allTextContents();
  expect(reasons).toHaveLength(await rows.count());
  for (const r of reasons) expect(r.length).toBeGreaterThan(20);
  // Every number and every gate is on the page; the words of each gate are one tap away.
  await expect(rows.last()).toContainText('Target');
  await expect(rows.last()).toContainText('ADX');
  await expect(rows.last().locator('.gate')).toHaveCount(12);
  await rows.last().locator('summary').click();
  await expect(rows.last().getByText(/^G1 Kill switch is off: pass/)).toBeVisible();
  await shot(page, 'journal', true);
  await page.getByRole('button', { name: 'Skipped' }).click();
  await expect(page.getByText('No rows for this filter')).toBeVisible();
  await page.getByRole('button', { name: 'Show all rows' }).click();
  await expect(rows).toHaveCount(6);
  await page.getByLabel('Day').selectOption('2026-12-22');
  await expect(rows).toHaveCount(2);
  const [csv] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name: 'Download these 2 rows as CSV' }).click()]);
  expect(csv.suggestedFilename()).toBe('tradepilot-journal-replay.csv');

  await page.getByRole('navigation').getByRole('link', { name: 'Results' }).click();
  await expect(page.getByText('Longest losing run')).toBeVisible();
  await expect(page.getByText('Made-up sample data').last()).toBeVisible();
  await shot(page, 'results-replay', true);
  // PAPER and LIVE have no trades yet. They say so on the same page, with what to do.
  await expect(page.getByText('Paper results, not real')).toBeVisible();
  await expect(page.getByText('Results appear after the first LIVE trade closes.')).toBeVisible();
  await page.getByRole('link', { name: 'Open Connect' }).scrollIntoViewIfNeeded();
  await shot(page, 'results-paper-empty');
});

test('kill switch: visible on every screen, one tap on, asks before off', async ({ page }) => {
  await logIn(page, url);
  for (const tab of ['Charts', 'Scan', 'Journal', 'Results', 'Connect', 'Settings', 'Today']) {
    await page.getByRole('navigation').getByRole('link', { name: tab }).click();
    await expect(page.getByRole('button', { name: 'Kill switch' })).toBeInViewport();
    await expect(page.locator('.badge')).toBeInViewport();
    await noSideScroll(page);
  }
  await page.getByRole('button', { name: 'Kill switch' }).click();
  await expect(page.getByRole('alert')).toContainText('Kill switch on');
  await expect(page.getByRole('button', { name: 'Play the 3 sample days' })).toHaveCount(0);
  await shot(page, 'state-kill-switch-on');
  await page.getByRole('button', { name: 'Kill switch is ON' }).click();
  await page.getByRole('button', { name: 'Keep it on' }).click();
  expect(server.rt.state().kill.on).toBe(true);
  await page.getByRole('button', { name: 'Kill switch is ON' }).click();
  await page.getByRole('button', { name: 'Turn off' }).click();
  await expect(page.getByRole('button', { name: 'Kill switch', exact: true })).toBeVisible();
  expect(server.rt.state().kill.on).toBe(false);
});

test('Settings: the mode and what trades come first, limits and numbers lower (D111)', async ({ page }) => {
  await logIn(page, url);
  await page.getByRole('navigation').getByRole('link', { name: 'Settings' }).click();
  const box = async (id: string) => (await page.locator(id).boundingBox())!;
  await expect(page.locator('#set-run')).toBeVisible();
  const tops = [];
  for (const id of ['#set-mode', '#set-run', '#set-watchlist', '#set-profit', '#set-limits', '#set-strategy', '.about', '#live-switch']) tops.push((await page.locator(id).first().boundingBox())!.y);
  expect(tops).toEqual([...tops].sort((a, b) => a - b));
  await expect(page.locator('#set-strategy')).toContainText('They never change Shraddha 1, Shraddha 2 Jurik and Shraddha 3 Stocks.');
  await noSideScroll(page);
  for (const width of [820, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    const [mode, run, limits] = [await box('#set-mode'), await box('#set-run'), await box('#set-limits')];
    expect(run.y).toBe(mode.y);
    expect(run.x).toBeGreaterThan(mode.x);
    expect(limits.y).toBeGreaterThan(run.y + run.height);
    await noSideScroll(page);
    await shot(page, `settings-${width}`, true);
  }
});

test('Settings: one tap switches between the default and the tuned strategy values, with Undo (D55)', async ({ page }) => {
  await logIn(page, url);
  await page.getByRole('navigation').getByRole('link', { name: 'Settings' }).click();
  const card = page.locator('.card', { hasText: 'Numbers for Default and Tuned' });
  const at = async (name: string) => {
    await card.evaluate((el) => (el as unknown as { scrollIntoView(o: object): void }).scrollIntoView({ block: 'center' }));
    await shot(page, name);
  };
  const [byDefault, tuned] = [card.getByRole('button', { name: 'Use default values' }), card.getByRole('button', { name: 'Use tuned values' })];
  await expect(card.getByText('In use: Default values')).toBeVisible();
  await expect(byDefault).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.about').getByText('The tuned values are not proven')).toBeVisible();
  await at('settings-strategy-default');
  // Half-typed text in another field survives the switch.
  const paper = page.locator('.card', { hasText: 'PAPER limits' });
  await paper.getByLabel('Trades per day').fill('3');
  const start = structuredClone(server.rt.getSettings());
  const top = (await tuned.boundingBox())!.y - (await card.boundingBox())!.y;
  const height = (await card.boundingBox())!.height;
  await tuned.click();
  await expect(card.getByText('In use: Tuned values')).toBeVisible();
  expect((await tuned.boundingBox())!.y - (await card.boundingBox())!.y).toBe(top);
  expect((await card.boundingBox())!.height).toBe(height);
  expect(server.rt.getSettings().signal).toMatchObject({ ema_fast: 15, ema_slow: 40 });
  await expect(paper.getByLabel('Options: stop-loss')).toHaveValue('60');
  await expect(paper.getByLabel('Trades per day')).toHaveValue('3');
  await at('settings-strategy-tuned');
  await card.getByRole('button', { name: 'Undo' }).click();
  await expect(card.getByText('Put back.')).toBeVisible();
  expect(server.rt.getSettings()).toEqual(start);
  const both = card.getByRole('button', { name: 'Use tuned until 11:00, then default' });
  await both.click();
  await expect(card.getByText('In use: Tuned values, then default values')).toBeVisible();
  await expect(both).toHaveAttribute('aria-pressed', 'true');
  expect(server.rt.getSettings().strategy.switchDaily).toBe(true);
  await at('settings-strategy-switch-saved');
  await page.reload();
  await expect(card.getByText(/Right now: (tuned|default) values\./)).toBeVisible();
  await at('settings-strategy-switch');
  await expect(card.getByText('There is nothing to type here.')).toBeVisible();
  await expect(card.getByLabel('Fast EMA')).toBeDisabled();
  await expect(card.getByRole('button', { name: 'Save these numbers' })).toHaveCount(0);
  await card.getByText('There is nothing to type here.').scrollIntoViewIfNeeded();
  await shot(page, 'settings-strategy-switch-locked');
  await expect(paper.getByLabel('Options: stop-loss')).toBeDisabled();
  await expect(paper.getByLabel('Trades per day')).toBeEnabled();
  await paper.getByRole('button', { name: 'Save PAPER limits' }).scrollIntoViewIfNeeded();
  await shot(page, 'settings-paper-switch-locked');
  await byDefault.click();
  await card.getByRole('button', { name: 'Undo' }).click();
  await expect(card.getByText('Put back.')).toBeVisible();
  expect(server.rt.getSettings().strategy.switchDaily).toBe(true);
  const side = card.getByRole('button', { name: 'Use both side by side' });
  await side.click();
  await expect(card.getByText('In use: Default and tuned values, side by side')).toBeVisible();
  await expect(side).toHaveAttribute('aria-pressed', 'true');
  expect(server.rt.getSettings().strategy.both).toBe(true);
  await noSideScroll(page);
  await at('settings-strategy-both');
  await card.getByRole('button', { name: 'Undo' }).click();
  await expect(card.getByText('Put back.')).toBeVisible();
  expect(server.rt.getSettings().strategy).toEqual({ switchDaily: true, named: ['shraddha-1', 'shraddha-2', 'shraddha-3'] });
  await byDefault.click();
  await expect(card.getByText('In use: Default values')).toBeVisible();
  expect(server.rt.getSettings()).toEqual(start);
  // Both sets and the values in use, side by side, with nothing to open.
  await expect(card.getByRole('row', { name: /^Fast EMA \(candles\) 9 15/ })).toBeVisible();
  await card.getByRole('table').scrollIntoViewIfNeeded();
  await at('settings-strategy-compare');
  await card.getByLabel('Fast EMA').fill('7');
  await expect(card.getByText('Not saved yet')).toBeVisible();
  await card.getByRole('button', { name: 'Save these numbers' }).click();
  await expect(card.getByText('In use: Your own values')).toBeVisible();
  await expect(card.getByRole('button', { name: 'Undo' })).toHaveCount(1);
  await at('settings-strategy-own');
  await byDefault.click();
  await expect(card.getByText('In use: Default values')).toBeVisible();
  await expect(card.getByLabel('Fast EMA')).toHaveValue('9');
  // The server refuses: the reason shows, and nothing changed.
  await page.route('**/api/settings/strategy', (route) => route.fulfill({ status: 400, json: { errors: { use: 'The tuned values are not proven, so they cannot be picked while LIVE is on or a LIVE trade is open. Go back to PAPER first.' } } }));
  await tuned.click();
  await expect(card.getByText('Go back to PAPER first')).toBeVisible();
  await expect(card.getByText('In use: Default values')).toBeVisible();
  await at('settings-strategy-refused');
});

test('Settings: a bad value is explained next to its field, a good one is saved, PAPER and LIVE stay off', async ({ page }) => {
  await logIn(page, url);
  await page.getByRole('navigation').getByRole('link', { name: 'Settings' }).click();
  await shot(page, 'settings', true);
  const before = server.rt.getSettings().paper;
  const paper = page.locator('.card', { hasText: 'PAPER limits' });
  await paper.getByLabel('Risk per trade').fill('500');
  await paper.getByRole('button', { name: 'Save' }).click();
  await expect(paper.getByText('Enter 100 or less')).toBeVisible();
  await paper.getByLabel('Risk per trade').scrollIntoViewIfNeeded();
  await shot(page, 'settings-error');
  // The way amounts are written in India is a number too.
  await paper.getByLabel('Capital (₹)').fill('₹2,00,000');
  await paper.getByLabel('Risk per trade').fill('1');
  await paper.getByRole('button', { name: 'Save' }).click();
  await expect(paper.getByText('Saved', { exact: true })).toBeVisible();
  expect(server.rt.getSettings().paper).toMatchObject({ capital_rupees: 200000, risk_per_trade_pct: 1 });
  await paper.getByRole('button', { name: 'Undo' }).click();
  await expect(paper.getByText('Put back')).toBeVisible();
  expect(server.rt.getSettings().paper).toEqual(before);
  await expect(paper.getByLabel('Risk per trade')).toHaveValue(String(before.risk_per_trade_pct));
  await paper.getByLabel('Capital (₹)').fill('two lakh');
  await paper.getByRole('button', { name: 'Save' }).click();
  await expect(paper.getByText('Enter a number above 0')).toBeVisible();
  expect(server.rt.getSettings().paper).toEqual(before);
  await expect(page.locator('#live-switch')).toContainText('L1 Live trading allowed on the server not done');
  await expect(page.getByRole('button', { name: 'Switch to LIVE' })).toHaveCount(0);
  await page.getByRole('button', { name: 'PAPER', exact: true }).click();
  await expect(page.getByText('PAPER cannot start: config/charges.json is not filled in')).toBeVisible();
  await expect(page.locator('.badge')).toHaveText('REPLAY');
});

test('Connect shows what is missing', async ({ page }) => {
  await logIn(page, url);
  await page.getByRole('navigation').getByRole('link', { name: 'Connect' }).click();
  await expect(page.getByText('Fill config/charges.json')).toBeVisible();
  await shot(page, 'connect-not-ready', true);
});

test('loading, error and lost connection states', async ({ page }) => {
  await logIn(page, url);
  const gate = Promise.withResolvers<void>();
  await page.route('**/api/journal?*', async (route) => {
    await gate.promise;
    await route.abort();
  });
  await page.getByRole('navigation').getByRole('link', { name: 'Journal' }).click();
  await expect(page.getByLabel('Loading the journal')).toBeVisible();
  await shot(page, 'state-loading');
  gate.resolve();
  await expect(page.getByRole('alert')).toContainText('The server did not answer');
  await shot(page, 'state-error');
  await page.unrouteAll();
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByText('No rows yet')).toBeVisible();
  await shot(page, 'journal-empty');

  await server.app.close();
  await expect(page.getByText('Connection to the server lost')).toBeVisible();
  await shot(page, 'state-connection-lost');
});

const banner = (c: Condition) => (s: AppState): AppState => ({ ...s, mode: 'PAPER', label: 'Paper results, not real', period: 'Today', replay: null, conditions: [c] });
const STATES: [string, Condition][] = [
  ['state-needs-login', { id: 'NEEDS_LOGIN', tone: 'warn', title: 'Log in to Zerodha to start today', next: 'The session ends at 06:00 every day.', goTo: 'connect' }],
  ['state-market-closed', { id: 'MARKET_CLOSED', tone: 'info', title: 'The market is closed', next: 'Trading hours are 09:15 to 15:30 IST on trading days.' }],
  ['state-data-stale', { id: 'DATA_STALE', tone: 'warn', title: 'Prices have stopped', next: 'No new trade starts until they return.' }],
];
for (const [name, condition] of STATES) {
  test(`${name}: says what happened and what to do next`, async ({ page }) => {
    await patchState(page, banner(condition));
    await logIn(page, url);
    await expect(page.getByText(condition.title)).toBeVisible();
    await expect(page.getByText(condition.next)).toBeVisible();
    await shot(page, name);
  });
}

test('Journal: a day with skipped signals says what stopped them, on a phone and a laptop', async ({ page }) => {
  // Made-up rows, because the sample days skip nothing.
  await page.route('**/api/journal?*', async (route) => {
    const res = await route.fetch();
    const real = (await res.json()) as JournalPage;
    const taken = real.rows.find((r) => r.kind === 'TAKEN')!;
    const skipped = (['G6', 'G7', 'G7'] as const).map((id, n): JournalRow => ({
      ...taken, id: 900 + n, kind: 'SKIPPED', symbol: null, underlying: `MADEUP${n + 1}`, code: id, reason: `LONG signal skipped by ${id}. Made-up reason for this test.`, stop: null, target: null, entry: null,
      gates: taken.gates!.map((g) => ({ ...g, pass: g.id !== id })),
    }));
    await route.fulfill({ response: res, json: { ...real, rows: [...skipped, ...real.rows] } });
  });
  await logIn(page, url);
  await playAll(page);
  await page.getByRole('navigation').getByRole('link', { name: 'Journal' }).click();
  await expect(page.locator('.stops li')).toHaveText(['G7 Worth it after costs2', 'G6 Liquidity1']);
  await expect(page.locator('.day').first()).toContainText('2 taken, 3 skipped, 2 closed');
  await expect(page.locator('.gate.fail')).toHaveCount(3);
  await shot(page, 'journal-skipped', true);
  await page.setViewportSize({ width: 1440, height: 900 });
  await shot(page, 'journal-skipped-1440', true);
});

test('playing again starts from zero', async ({ page }) => {
  await logIn(page, url);
  await playAll(page);
  await page.getByRole('button', { name: 'Play the sample days again' }).click();
  await expect(page.locator('.log li')).toHaveCount(0);
});

test('logging out of TradePilot ends the session', async ({ page }) => {
  await logIn(page, url);
  await page.getByRole('navigation').getByRole('link', { name: 'Settings' }).click();
  await page.getByRole('button', { name: 'Log out of TradePilot' }).click();
  await expect(page.getByLabel('TradePilot password')).toBeVisible();
  await page.reload();
  await expect(page.getByLabel('TradePilot password')).toBeVisible();
});

test('a long Activity list keeps its size and scrolls inside its own box', async ({ page }) => {
  await logIn(page, url);
  await playAll(page);
  const feed = page.getByRole('list', { name: 'Activity, newest first' });
  const size = () => feed.evaluate((el: { clientHeight: number; scrollHeight: number }) => [el.clientHeight, el.scrollHeight] as const);
  const [height, content] = await size();
  expect(height).toBe(260);
  expect(content).toBeGreaterThan(height);
  const last = feed.getByRole('listitem').last();
  await last.scrollIntoViewIfNeeded();
  await expect(last).toBeInViewport();
  expect((await size())[0]).toBe(260);
});

test('a long Watching list keeps its size and scrolls inside its own box', async ({ page }) => {
  // Made-up names, as many as an owner with three indices and ten stocks has.
  const watching = Array.from({ length: 13 }, (_, i) => ({ name: `MADEUP${i + 1}`, ts: null, close: null, lean: null, text: 'Waiting for the first candles' }));
  await patchState(page, (s) => ({ ...s, watching }));
  await logIn(page, url);
  const list = page.getByRole('list', { name: 'Watching' });
  expect(await list.evaluate((el: { clientHeight: number; scrollHeight: number }) => el.clientHeight === 260 && el.scrollHeight > 260)).toBe(true);
  await page.getByText('MADEUP13').scrollIntoViewIfNeeded();
  await expect(page.getByText('MADEUP13')).toBeInViewport();
  await playAll(page);
  await shot(page, 'today-long-lists', true);
  await page.setViewportSize({ width: 1440, height: 900 });
  await shot(page, 'today-long-lists-1440', true);
});

test('every screen fits small phones, foldables, laptops and large monitors', async ({ page }) => {
  test.setTimeout(90_000);
  await logIn(page, url);
  await playAll(page);
  for (const [width, height] of [[320, 640], [400, 890], [412, 915], [915, 412], [744, 1133], [810, 870], [870, 810], [820, 900], [1024, 768], [1200, 800], [1440, 900], [1920, 1080], [2560, 1440]] as const) {
    await page.setViewportSize({ width, height });
    for (const tab of ['Charts', 'Scan', 'Journal', 'Results', 'Connect', 'Settings', 'Today']) {
      await page.getByRole('navigation').getByRole('link', { name: tab }).click();
      await expect(page.locator('main h1')).toHaveText(tab);
      await expect(page.locator('[aria-label^="Loading"]')).toHaveCount(0);
      await noSideScroll(page);
      await expect(page.getByRole('button', { name: 'Kill switch' })).toBeInViewport();
    }
    // The result of the day is the largest number on the page, on one line, inside its card.
    const big = await page.locator('.session .big-one dd').evaluate((el) => {
      const e = el as unknown as { scrollWidth: number; clientWidth: number };
      return e.scrollWidth <= e.clientWidth;
    });
    expect(big).toBe(true);
    // The next step is on the first screen without scrolling. A phone on its side is too low for that.
    if (height > 480) await expect(page.getByRole('link', { name: 'Set up PAPER' })).toBeInViewport();
    if ([400, 810, 820, 1440, 1920].includes(width)) await shot(page, `today-${width}`);
    if ([820, 1440].includes(width)) {
      for (const tab of ['Journal', 'Connect', 'Settings']) {
        await page.getByRole('navigation').getByRole('link', { name: tab }).click();
        await expect(page.locator('main h1')).toHaveText(tab);
        await expect(page.locator('[aria-label^="Loading"]')).toHaveCount(0);
        await shot(page, `${tab.toLowerCase()}-${width}`, true);
      }
    }
  }
});
