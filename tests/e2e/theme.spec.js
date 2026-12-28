// Light / dark / system theme switcher across Dashboard, Archivio video, and Popup.

import { test, expect } from './harness.js';

const LIGHT_BG = 'rgb(245, 246, 248)';
const DARK_BG = 'rgb(17, 20, 24)';

test('light theme overrides a dark OS setting across Dashboard, Archivio video, and Popup', async ({
  context,
  extensionId,
}) => {
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (err) => errors.push(err.message));

  // Emulate a user whose OS is in dark mode.
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.goto(`chrome-extension://${extensionId}/dashboard/dashboard.html#oggi`);

  const bgOf = (p) => p.evaluate(() => getComputedStyle(document.body).backgroundColor);
  expect(await bgOf(page)).toBe(DARK_BG);
  await expect(page.locator('#theme-toggle')).toHaveText('☀ Chiaro');

  // One click in the topbar switches immediately to light theme.
  await page.click('#theme-toggle');
  await expect.poll(() => bgOf(page)).toBe(LIGHT_BG);
  await expect(page.locator('#theme-toggle')).toHaveText('☾ Scuro');

  // Navigating to Archivio video preserves the chosen light theme even under dark OS.
  await page.click('#nav-video-search');
  await page.waitForURL(`chrome-extension://${extensionId}/dashboard/search.html`);
  await expect.poll(() => bgOf(page)).toBe(LIGHT_BG);
  await expect(page.locator('#theme-toggle')).toHaveText('☾ Scuro');

  // Popup also inherits the saved light theme.
  const popup = await context.newPage();
  popup.on('pageerror', (err) => errors.push(err.message));
  await popup.emulateMedia({ colorScheme: 'dark' });
  await popup.goto(`chrome-extension://${extensionId}/popup/popup.html`);
  await expect.poll(() => bgOf(popup)).toBe(LIGHT_BG);

  // Switching back to "Automatico (segue il sistema)" in Impostazioni restores dark OS mode.
  await page.goto(`chrome-extension://${extensionId}/dashboard/dashboard.html#impostazioni`);
  await expect(page.locator('#theme-select')).toHaveValue('light');
  await page.selectOption('#theme-select', 'system');
  await expect.poll(() => bgOf(page)).toBe(DARK_BG);
  await expect.poll(() => bgOf(popup)).toBe(DARK_BG);

  expect(errors).toEqual([]);
});
