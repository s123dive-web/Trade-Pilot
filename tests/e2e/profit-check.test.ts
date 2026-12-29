// O15 in the browser: the switch, the trade log and the comparison on Results. All prices are made-up.
import { expect, test } from '@playwright/test';
import { fromIst } from '../../core/time.ts';
import { closedPosition } from '../fixtures/live.ts';
import { paperServer } from '../fixtures/paper.ts';
import { logIn, noSideScroll, shot } from './helpers.ts';

const DAY = '2026-12-22';
const SIZES = [[320, 640], [360, 800], [820, 900], [1440, 900]] as const;
let p: Awaited<ReturnType<typeof paperServer>>;
let url: string;
test.beforeEach(async () => {
  p = await paperServer({ at: '15:40' });
  url = await p.listen();
});
test.afterEach(() => p.close());

test('O15: on by default, one tap switches it off, Undo puts it back, and it fits every width', async ({ page }) => {
  await logIn(page, url);
  await page.goto(`${url}/#settings`);
  const card = page.locator('#set-profit');
  const box = card.getByRole('checkbox');
  await expect(box).toBeChecked();
  for (const [width, height] of SIZES) {
    await page.setViewportSize({ width, height });
    await card.scrollIntoViewIfNeeded();
    await noSideScroll(page);
    await shot(page, `settings-profit-check-${width}`);
  }
  await box.click();
  await expect(card.getByRole('status')).toHaveText('Saved');
  await expect(box).not.toBeChecked();
  expect(p.rt.getSettings().profitCheck).toEqual({ enabled: false });
  await card.getByRole('button', { name: 'Undo' }).click();
  await expect(box).toBeChecked();
  expect(p.rt.getSettings().profitCheck).toEqual({ enabled: true });
});

test('O15: Today says why, and Results compares it with leaving the trade alone', async ({ page }) => {
  await p.rt.switchMode('PAPER');
  p.db.saveCandles('MADEUP', Array.from({ length: 25 }, (_, i) => ({ ts: fromIst(DAY, '09:15') + i * 900_000, open: 100_500, high: i === 10 ? 101_600 : 100_500, low: 100_500, close: 100_500, volume: 0 })));
  const booked = { exitReason: 'PROFIT_CHECK', exitNote: 'it gave back 40% of its best profit and the last hour went against it', filledQty: 100, entryPaise: 100_000, exitPaise: 100_600, stopPaise: 99_250, targetPaise: 101_500, openedAt: fromIst(DAY, '09:46'), closedAt: fromIst(DAY, '11:01'), net: 33_000, gross: 60_000, charges: 27_000 } as const;
  p.db.savePosition(closedPosition(1, DAY, booked));
  p.db.savePosition(closedPosition(2, DAY, { ...booked, underlying: 'NOCANDLES', instrument: { ...closedPosition(2, DAY).instrument, symbol: 'NOCANDLES' } }));
  await logIn(page, url);
  await expect(page.locator('main')).toContainText('because profit was booked by the hourly check: it gave back 40% of its best profit and the last hour went against it');
  for (const [width, height] of SIZES) {
    await page.setViewportSize({ width, height });
    await shot(page, `today-profit-check-${width}`, width < 1000);
  }
  await page.goto(`${url}/#results`);
  const card = page.locator('.card', { has: page.getByRole('heading', { name: 'Hourly profit check' }) });
  await expect(card).toContainText('It closed 2 trades early.');
  await expect(card).toContainText('1 trade not in this comparison');
  await expect(page.getByText('If left alone: not known yet')).toBeVisible();
  await expect(page.getByText(/If left alone: about/)).toBeVisible();
  for (const [width, height] of SIZES) {
    await page.setViewportSize({ width, height });
    await shot(page, `results-profit-check-${width}`, true);
  }
});
