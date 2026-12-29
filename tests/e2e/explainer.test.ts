// P5: AI text is marked, and Settings lists the models. The AI is a stand-in.
import { expect, test } from '@playwright/test';
import { testServer } from '../fixtures/server.ts';
import { logIn, shot } from './helpers.ts';

test('turn AI on in Settings, then the Journal marks AI-written text and keeps the plain reason', async ({ page }) => {
  const s = await testServer({
    ai: {
      models: async () => [{ id: 'made-up-model', name: 'Made-up model' }],
      ask: async ({ user }) => (user.includes('"entries"') ? 'The rules traded the signals of the day and closed everything before the end.' : 'The app followed its rules here, because the price moved to one side of its averages.'),
    },
  });
  await logIn(page, await s.listen());
  await page.getByRole('navigation').getByRole('link', { name: 'Settings' }).click();
  const card = page.locator('.card', { hasText: 'AI explainer' });
  await card.getByLabel('Use AI for explanations').check();
  await card.getByRole('button', { name: 'Save' }).click();
  await expect(card.getByText('Pick a model first')).toBeVisible();
  await card.getByLabel('Model').selectOption('made-up-model');
  await card.getByRole('button', { name: 'Save' }).click();
  await expect(card.getByText('Saved', { exact: true })).toBeVisible();
  await card.getByRole('button', { name: 'Save' }).scrollIntoViewIfNeeded();
  await shot(page, 'settings-ai');
  await page.getByRole('navigation').getByRole('link', { name: 'Today' }).click();
  await page.getByRole('button', { name: 'Play the 3 sample days' }).click();
  await expect(page.getByText('75 of 75 candles')).toBeVisible({ timeout: 20_000 });
  await page.getByRole('navigation').getByRole('link', { name: 'Journal' }).click();
  await expect(page.locator('.journal .ai')).toHaveCount(6);
  await expect(page.locator('.short .ai')).toHaveCount(2);
  await expect(page.locator('.journal .plain')).toHaveCount(6);
  await shot(page, 'journal-ai', true);
  await s.close();
});
