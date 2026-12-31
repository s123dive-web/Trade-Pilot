// Change request 1 in the browser at 360 x 800: O11 limits in rupees, O12 how sure, O13 PAPER tests. All numbers are made-up.
import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import type { ChargesFile } from '../../core/costs.ts';
import type { Limits } from '../../core/types.ts';
import { closedPosition, LIVE_LIMITS } from '../fixtures/live.ts';
import { testServer } from '../fixtures/server.ts';
import { logIn, noSideScroll, shot } from './helpers.ts';

const key = JSON.parse(readFileSync('sample-data/answer_key_2.json', 'utf8')) as {
  rates: ChargesFile;
  limits_cases: { in: Limits & { max_same_way_index_trades: number; indices_watched: number; stocks_watched: number } }[];
  confidence_cases: { nets_paise: number[] }[];
};
let server: Awaited<ReturnType<typeof testServer>>;
let url: string;
test.beforeEach(async () => {
  server = await testServer({ charges: key.rates });
  // The answer key counts one set of rules, so the named strategies are off here (D103).
  server.rt.changeRunning(['default']);
  url = await server.listen();
});
test.afterEach(() => server.close());

const open = async (page: Page, tab: string) => {
  await page.getByRole('navigation').getByRole('link', { name: tab }).click();
  await expect(page.locator('main h1')).toHaveText(tab);
};
const cardOf = (page: Page, title: string) => page.locator('.card').filter({ has: page.getByRole('heading', { name: title, exact: true }) });
const middle = async (page: Page, card: ReturnType<Page['locator']>, name: string) => {
  await card.evaluate((el) => (el as unknown as { scrollIntoView(o: object): void }).scrollIntoView({ block: 'center' }));
  await shot(page, name);
};
const limits = (n: number): Limits => {
  const { max_same_way_index_trades: _m, indices_watched: _i, stocks_watched: _s, ...l } = key.limits_cases[n]!.in;
  return { ...l, max_trades_per_day: 6 };
};
const watch = (n: number) => {
  const { indices_watched, stocks_watched } = key.limits_cases[n]!.in;
  expect(server.rt.changeSetting('watchlist', { indices: ['NIFTY', 'BANKNIFTY', 'SENSEX'].slice(0, indices_watched), stocks: Array.from({ length: stocks_watched }, (_, i) => `MADEUP${i + 1}`) }).errors).toEqual({});
};

test('O11: the PAPER limits in rupees, without and with the warning, and at every width', async ({ page }) => {
  watch(0);
  expect(server.rt.changeSetting('paper', limits(0)).errors).toEqual({});
  await logIn(page, url);
  await open(page, 'Settings');
  const card = cardOf(page, 'PAPER limits');
  await expect(card).toContainText('With ₹2,00,000: an option trade risks up to ₹4,000 and a stock trade up to ₹375.');
  await expect(card).toContainText('about ₹9,500 (2 option trades, 4 stock trades)');
  await expect(card).toContainText('about 34 in 100 option trades and 38 in 100 stock trades must reach the target');
  await expect(card).not.toContainText('Warning.');
  await middle(page, card, 'settings-paper-rupees');

  expect(server.rt.changeSetting('paper', limits(2)).errors).toEqual({});
  await page.reload();
  await expect(card.getByText('Warning.')).toBeVisible();
  await expect(card).toContainText('That is more than the daily loss limit, so one bad moment could pass it.');
  await middle(page, card, 'settings-paper-rupees-warning');
  for (const width of [320, 820, 1440]) {
    await page.setViewportSize({ width, height: 800 });
    await noSideScroll(page);
  }
});

test('O11: the LIVE card keeps its text while a limit is empty, then says the week and the total too', async ({ page }) => {
  await logIn(page, url);
  await open(page, 'Settings');
  const card = cardOf(page, 'LIVE limits');
  await expect(card).toContainText('Not filled in yet. LIVE stays locked until every field has a value.');
  await middle(page, card, 'settings-live-empty');
  expect(server.rt.changeSetting('live', LIVE_LIMITS).errors).toEqual({});
  await page.reload();
  await expect(card).toContainText('Everything closes when the day is down ₹8,000, the week ₹16,000, or LIVE in all ₹30,000.');
  await middle(page, card, 'settings-live-rupees');
});

test('O13: a PAPER test is off, refused with both on, refused without times, saved, and undone', async ({ page }) => {
  await logIn(page, url);
  await open(page, 'Settings');
  const card = cardOf(page, 'PAPER tests');
  await expect(card).toContainText('In use: no test');
  await middle(page, card, 'settings-tests-off');
  const save = card.getByRole('button', { name: 'Save PAPER tests' });
  await card.getByLabel(/Midday pause/).check();
  await save.click();
  await expect(card.getByText('Enter a time as HH:MM')).toHaveCount(2);
  await middle(page, card, 'settings-tests-error');
  await card.getByLabel('Pause from (IST)').fill('11:30');
  await card.getByLabel('Pause until (IST)').fill('13:00');
  await card.getByLabel(/VWAP exit/).check();
  await save.click();
  await expect(card.getByText('Turn the other test off first, so the results can be told apart.').first()).toBeVisible();
  await middle(page, card, 'settings-tests-refused');
  await card.getByLabel(/VWAP exit/).uncheck();
  await save.click();
  await expect(card).toContainText('In use: midday pause, 11:30 to 13:00');
  expect(server.rt.getSettings().tests).toEqual({ pause_on: true, pause_from: '11:30', pause_to: '13:00', vwap_exit_on: false });
  await middle(page, card, 'settings-tests-on');
  await card.getByRole('button', { name: 'Undo' }).click();
  await expect(card).toContainText('In use: no test');
  expect(server.rt.getSettings().tests.pause_on).toBe(false);
});

test('O12: how sure, for too few, losing, below 95% and 95% or more; then by test', async ({ page }) => {
  let n = 0;
  const trade = (net: number, o: { test?: string } = {}) => server.db.savePosition(closedPosition(n++, '2026-11-02', { net, gross: net + 5000, charges: 5000, ...o }));
  const show = async (text: string, name: string) => {
    await page.reload();
    const card = page.locator('.card', { hasText: 'How sure is this?' });
    await expect(card).toContainText(text);
    await expect(card).toContainText('A rough guide: it treats every trade as alike.');
    await expect(card).toContainText(/paper results, not real/i);
    await middle(page, card, name);
  };
  const only = (nets: number[]) => {
    n = 0; // the same trades again with other results, so each list must be longer than the one before
    nets.forEach((x) => trade(x));
  };
  await logIn(page, url);
  await open(page, 'Results');
  // REPLAY never gets the card.
  await expect(page.getByText('How sure is this?')).toHaveCount(0);
  only(key.confidence_cases[3]!.nets_paise);
  await show('Too few trades to say whether this is more than luck.', 'results-sure-too-few');
  only(key.confidence_cases[2]!.nets_paise);
  await show('Average −₹105.87 a trade over 8 closed trades. The average is not above zero.', 'results-sure-losing');
  only(key.confidence_cases[0]!.nets_paise);
  await show('Average ₹107.80 a trade over 12 closed trades. The chance that the true average is above zero is about 76%. Below 95% it can be luck. At this rate it would take about 63 trades to tell.', 'results-sure-below-95');
  only([...key.confidence_cases[1]!.nets_paise, ...key.confidence_cases[1]!.nets_paise]);
  await show('The chance that the true average is above zero is about 96%.', 'results-sure-95');
  await expect(page.getByText('it can be luck')).toHaveCount(0);
  await expect(page.getByText('By test')).toHaveCount(0);

  trade(-42_814, { test: 'vwap-exit' });
  trade(69_686, { test: 'pause 11:30-13:00' });
  await page.reload();
  const split = page.locator('section', { hasText: 'By test' }).last();
  await expect(split).toContainText('VWAP exit, stocks');
  await expect(split).toContainText('Midday pause, 11:30 to 13:00');
  await expect(split).toContainText('No test');
  await expect(page.getByText('Days with a test and days without are different days, so a difference can be luck.')).toBeVisible();
  await middle(page, split, 'results-by-test');
  // Everything is on the page at once: nothing to open, on a phone or a laptop.
  await expect(page.locator('main details, main .tabs')).toHaveCount(0);
  await expect(page.getByRole('list', { name: 'Trade by trade, newest first' }).getByRole('listitem')).toHaveCount(n);
  for (const [width, height] of [[360, 800], [400, 890], [810, 870], [1440, 900], [1920, 1080]] as const) {
    await page.setViewportSize({ width, height });
    await shot(page, `results-paper-${width}`, true);
  }
});
