// O16 in the browser: "Paper on historical data" at the bottom of Results. All prices are made-up.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { MINUTE } from '../../core/time.ts';
import type { Candle } from '../../core/types.ts';
import type { HistoryPage, HistoryRun, HistoryTrade } from '../../server/api-types.ts';
import { sampleCandles } from '../fixtures/load.ts';
import { NIFTY_TOKEN, niftyCandles, paperServer, STOCK_TOKEN } from '../fixtures/paper.ts';
import { logIn, noSideScroll, shot } from './helpers.ts';

const SIZES = [[320, 640], [360, 800], [400, 890], [810, 870], [1024, 768], [1440, 900], [1920, 1080]] as const;
const minutes = (list: Candle[]) => list.flatMap((c) => Array.from({ length: 15 }, (_, n) => ({ ...c, ts: c.ts + n * MINUTE, high: c.open, low: c.open, close: c.open })));
const section = (page: Page) => page.getByRole('region', { name: 'Paper on historical data' });
let p: Awaited<ReturnType<typeof paperServer>>;
let dir: string;
let url: string;
const open = async (at: string) => {
  p = await paperServer({ at, day: '2026-12-23', watch: { indices: ['NIFTY'], stocks: ['MADEUP'] }, historyPath: join(dir, 'history.db') });
  p.kite.state.minutes.set(STOCK_TOKEN, minutes(sampleCandles()));
  p.kite.state.minutes.set(NIFTY_TOKEN, minutes(niftyCandles()));
  url = await p.listen();
};
test.beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'tp-past-'));
});
test.afterEach(async () => {
  await p.close();
  rmSync(dir, { recursive: true, force: true });
});

/** Changes the answer of the server, for states and sizes that a test cannot wait for. */
const patch = (page: Page, change: (h: HistoryPage) => HistoryPage) => page.route('**/api/history', async (route) => {
  const res = await route.fetch();
  await route.fulfill({ response: res, json: change((await res.json()) as HistoryPage) });
});

test('O16: it says what to do first, then one tap plays the days and shows the three runs', async ({ page }) => {
  await open('16:00');
  await logIn(page, url);
  await page.goto(`${url}/#results`);
  const box = section(page);
  await expect(box).toContainText('Simulated on past prices, not real');
  await expect(box.getByRole('link', { name: 'Open Connect' })).toBeVisible();
  await box.scrollIntoViewIfNeeded();
  await shot(page, 'past-days-empty');
  await p.zerodhaLogin();
  await page.reload();
  await box.getByRole('button', { name: 'Run it now' }).click();
  const table = box.getByRole('table', { name: 'How each did' });
  await expect(table).toBeVisible({ timeout: 30_000 });
  await expect(table.getByRole('columnheader')).toHaveText(['Default', 'Tuned', 'Both together']);
  await expect(box).toContainText('had no option price available, so no trade was made. The price is not guessed.');
  await expect(box.getByRole('button', { name: 'Run again' })).toBeEnabled();
  await box.getByRole('button', { name: 'Run again' }).click();
  await expect(box.getByRole('button', { name: 'Run again' })).toBeEnabled({ timeout: 30_000 });
  expect(p.kite.writes()).toEqual([]);
  // The settings change, and the page says that this result is of the old ones.
  p.rt.changeSetting('watchlist', { indices: [], stocks: ['MADEUP'] });
  await page.reload();
  await expect(box).toContainText('Your settings have changed since this run');
});

test('O16: every state has a next step, and ten full days fit every width', async ({ page }) => {
  await open('16:00');
  await p.zerodhaLogin();
  p.rt.runHistory();
  await expect.poll(() => p.rt.historyPage()?.result?.runs.length, { timeout: 30_000 }).toBe(3);
  let state: HistoryPage['state'] = 'IDLE';
  let empty = false;
  let problem: string | null = null;
  await patch(page, (h) => ({ ...(empty ? { ...h, result: null } : tenDays(h)), state, problem, loggedIn: true, changed: false }));
  await logIn(page, url);
  await page.goto(`${url}/#results`);
  const box = section(page);
  await expect(box.getByRole('table', { name: 'Day by day' }).getByRole('row')).toHaveCount(11);
  await expect(box.getByRole('table', { name: 'Next to your real PAPER days' })).toBeVisible();
  for (const [width, height] of SIZES) {
    await page.setViewportSize({ width, height });
    await noSideScroll(page);
    // No number may be cut off or pushed out of its card.
    expect(await page.evaluate<string[]>(`[...document.querySelectorAll('.past .card')].filter((c) => c.scrollWidth > c.clientWidth + 1).map((c) => c.innerText.slice(0, 30))`), `cards at ${width}`).toEqual([]);
    await shot(page, `past-days-${width}`, true);
  }
  await page.setViewportSize({ width: 360, height: 800 });
  for (const [next, words] of [['WAITING', 'Waiting for the market to close'], ['SAVING', 'Saving the past prices'], ['RUNNING', 'Playing the past days']] as const) {
    state = next;
    await page.reload();
    await expect(box.getByRole('status').first()).toContainText(words);
    await expect(box.getByRole('button', { name: next === 'WAITING' ? 'Waiting' : 'Running' })).toBeDisabled();
    await expect(box.getByRole('table', { name: 'How each did' })).toBeVisible();
  }
  await box.scrollIntoViewIfNeeded();
  await shot(page, 'past-days-running');
  [state, empty, problem] = ['IDLE', true, 'Zerodha refused the login, so no new prices were saved. Log in again on the Connect page.'];
  await page.reload();
  await expect(box).toContainText('Zerodha refused the login');
  await expect(box.getByRole('button', { name: 'Run it now' })).toBeEnabled();
  await box.scrollIntoViewIfNeeded();
  await shot(page, 'past-days-problem');
});

test('O16: the 180 days stand under the ten days, and fit every width', async ({ page }) => {
  await open('16:00');
  await p.zerodhaLogin();
  p.rt.runHistory();
  await expect.poll(() => p.rt.historyPage()?.result?.runs.length, { timeout: 30_000 }).toBe(3);
  const ten = tenDays(p.rt.historyPage()!).result!;
  // 123 weekdays from 2 July, with the made-up days over and over.
  const days = Array.from({ length: 180 }, (_, n) => new Date(Date.UTC(2026, 6, 2 + n))).filter((d) => d.getUTCDay() % 6 !== 0).slice(0, 123).map((d) => d.toISOString().slice(0, 10));
  const runs = ten.runs.map((x) => ({ ...x, days: days.map((day, i) => ({ ...x.days[i % 10]!, day })), trades: 2_680, list: Array.from({ length: 250 }, (_, i) => x.list[i % 12]!) }));
  mkdirSync(join(dir, 'history-180'));
  writeFileSync(join(dir, 'history-180', 'result.json'), JSON.stringify({ ...ten, days, runs }));
  await logIn(page, url);
  await page.goto(`${url}/#results`);
  const box = page.getByRole('region', { name: 'Longer run on historical data' });
  await expect(box).toContainText('Simulated on past prices, not real');
  await expect(box).toContainText('123 market days');
  await expect(box.getByRole('table', { name: 'Month by month' }).getByRole('row')).toHaveCount(7);
  await expect(box.getByRole('table', { name: 'Day by day' }).getByRole('row')).toHaveCount(124);
  await expect(box).toContainText('Newest 200 of 2680');
  // 47 won of 2,680 in the made-up run; 39 of 88 stock trades and 8 of 20 option trades.
  await expect(box.getByRole('table', { name: 'How each did' }).getByRole('row', { name: 'Won %' })).toHaveText('Won %1.8%1.8%1.8%');
  await expect(box.getByRole('table', { name: 'Stocks and index options' }).getByRole('row', { name: 'Won %' })).toHaveText(['Won %44.3%44.3%44.3%', 'Won %40.0%40.0%40.0%']);
  await expect(section(page)).toBeVisible();
  for (const [width, height] of SIZES) {
    await page.setViewportSize({ width, height });
    await noSideScroll(page);
    expect(await page.evaluate<string[]>(`[...document.querySelectorAll('.past .card')].filter((c) => c.scrollWidth > c.clientWidth + 1).map((c) => c.innerText.slice(0, 30))`), `cards at ${width}`).toEqual([]);
    if (width === 360) await shot(page, `past-180-${width}`, true);
  }
});

/** Ten made-up days with large numbers in every cell. */
function tenDays(h: HistoryPage): HistoryPage {
  if (!h.result) return h;
  const days = ['15', '16', '17', '18', '21', '22', '23', '24', '28', '29'].map((d) => `2026-12-${d}`);
  const nets = [-184_321_55, 96_410_20, 0, -41_233_75, 122_875_10, -8_410_05, 64_998_30, -119_402_60, 201_334_45, -52_871_90];
  const trade: HistoryTrade = {
    openedAt: Date.parse('2026-12-29T04:16:00Z'), closedAt: Date.parse('2026-12-29T07:31:00Z'), symbol: 'BANKNIFTY26DEC63200CE', underlying: 'BANKNIFTY', kind: 'OPTION', side: 'BUY', set: 'tuned', qty: 1_350,
    entry: 28_185, exit: 45_090, net: 22_821_750, reason: 'PROFIT_CHECK', note: 'it gave back 40% of its best profit and the last hour went against it',
  };
  const runs = h.result.runs.map((x, n): HistoryRun => {
    const own = days.map((day, i) => ({ day, trades: nets[i] === 0 ? 0 : 12, net: Math.round(nets[i]! * (1 + n * 0.4)) }));
    return {
      ...x, days: own, net: own.reduce((a, d) => a + d.net, 0), charges: 4_812_377, trades: 108, wins: 47, deepestFall: -22_514_430,
      kinds: [{ name: 'STOCK', trades: 88, wins: 39, net: -3_120_455 }, { name: 'OPTION', trades: 20, wins: 8, net: 11_059_320 }],
      list: Array.from({ length: 12 }, (_, i) => (i % 2 ? trade : { ...trade, symbol: 'BHARATFORG', kind: 'STOCK' as const, side: 'SELL' as const, set: 'default' as const, net: -214_480, reason: 'STOP', note: null })),
    };
  });
  return {
    ...h, real: [{ day: '2026-12-28', trades: 6, net: -698_923 }, { day: '2026-12-29', trades: 31, net: 1_870_366 }],
    result: {
      ...h.result, days, runs, notChecked: [{ underlying: 'NYKAA', day: '2026-12-24' }],
      noPrice: ['15', '16', '17', '18', '21'].flatMap((d) => [{ underlying: 'NIFTY', day: `2026-12-${d}`, signals: 2 }, { underlying: 'SENSEX', day: `2026-12-${d}`, signals: 1 }]),
      used: { ...h.result.used, watchlist: { indices: ['NIFTY', 'SENSEX', 'BANKNIFTY'], stocks: 'RVNL BHARATFORG NYKAA INDIANB DRREDDY MAXHEALTH ADANIPORTS ONGC TATACONSUM ADANIENT TATASTEEL HINDALCO VEDL BEL HAL PNB CANBK DLF BSE DIXON'.split(' ') } },
    },
  };
}
