import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: 'tests/e2e',
  // Each test starts its own server on a free port, so they can run side by side.
  fullyParallel: true,
  workers: 3,
  reporter: 'list',
  // 360 x 800 is the phone size in the spec (O9).
  use: { viewport: { width: 360, height: 800 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, timezoneId: 'America/New_York' },
});
