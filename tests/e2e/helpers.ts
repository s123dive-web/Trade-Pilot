import { expect, type Page } from '@playwright/test';
import type { AppState } from '../../server/api-types.ts';
import { TEST_PASSWORD } from '../fixtures/server.ts';

export async function logIn(page: Page, url: string): Promise<void> {
  await page.goto(url);
  await page.getByLabel('TradePilot password').fill(TEST_PASSWORD);
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page.getByRole('navigation')).toBeVisible();
}

/** Nothing may stick out sideways, at any width. */
export async function noSideScroll(page: Page): Promise<void> {
  expect(await page.evaluate<number>('document.documentElement.scrollWidth')).toBeLessThanOrEqual(page.viewportSize()!.width);
}
export async function shot(page: Page, name: string, fullPage = false): Promise<void> {
  await noSideScroll(page);
  await page.evaluate('document.fonts.ready.then(() => true)');
  // A taller window instead of a stitched page, so the fixed bars stay at the edges.
  const size = page.viewportSize()!;
  if (fullPage) await page.setViewportSize({ width: size.width, height: Math.max(size.height, await page.evaluate<number>('document.documentElement.scrollHeight')) });
  await page.evaluate('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))');
  await page.screenshot({ path: `docs/screens/${name}.png`, animations: 'disabled' });
  if (fullPage) await page.setViewportSize(size);
}

/** Changes what the page receives from the server, to show a state that REPLAY cannot reach. */
export async function patchState(page: Page, change: (s: AppState) => AppState): Promise<void> {
  await page.routeWebSocket(/\/api\/ws$/, (ws) => {
    const server = ws.connectToServer();
    server.onMessage((m) => ws.send(JSON.stringify(change(JSON.parse(String(m)) as AppState))));
  });
  await page.route('**/api/state', async (route) => {
    const res = await route.fetch();
    await route.fulfill({ response: res, json: change((await res.json()) as AppState) });
  });
}
/** One card as a picture. The window is made tall first, so the fixed bar at the top does not cut through it. */
export async function shotOf(page: Page, selector: string, name: string): Promise<void> {
  const size = page.viewportSize()!;
  await page.setViewportSize({ width: size.width, height: 6000 });
  await page.locator(selector).screenshot({ path: `docs/screens/${name}.png`, animations: 'disabled' });
  await page.setViewportSize(size);
}
