// Wordlist-bar measure-and-overflow. Pixel-geometry by nature, so an authorized
// layout-test exception (cf. testing.md's delete-geometry-tests default) — it
// resizes the viewport to prove the action cluster folds into the kebab.

import { test, expect } from '@playwright/test';
import { stubPublisherFetches, gotoApp, scopeTo } from './helpers.js';

test.beforeEach(async ({ page }) => {
  await stubPublisherFetches(page);
});

const LONG_NAME = 'A Very Long Wordlist Name';

async function scopeToLongName(page) {
  await page.evaluate(name => window.__grawlixTest.addCustomWordlist({ name, entries: ['cat'], scores: [50] }), LONG_NAME);
  await page.evaluate(name => window.__grawlixTest.setRescoreRules(name, [{ query: 'score: 50', output: '80' }]), LONG_NAME);
  await scopeTo(page, LONG_NAME);
}

test('Download folds into the kebab as the bar narrows, and unfolds on widening', async ({ page }) => {
  await gotoApp(page);
  await scopeToLongName(page);
  const inlineDownload = page.locator('#wordlist-bar #download-btn');

  // Fold widths are font-metric-dependent — they shift between rendering
  // environments. Assert the fold, never a specific width; pinning one
  // reintroduces a flake that only surfaces under a different font.
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(inlineDownload).toHaveCount(1);
  await page.setViewportSize({ width: 320, height: 800 });
  await expect(inlineDownload).toHaveCount(0);

  const kebabItems = page.locator('#wordlist-bar .wls-kebab .split-btn-menu button');
  await expect(kebabItems.filter({ hasText: 'Download rescored' })).toHaveCount(1);
  await expect(kebabItems.filter({ hasText: 'Download original' })).toHaveCount(1);

  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(inlineDownload).toHaveCount(1);
  await expect(kebabItems.filter({ hasText: 'Download rescored' })).toHaveCount(0);
});

// Safari can run the app's script before its stylesheets load.
test('Download still folds when the styles arrive after the app starts', async ({ page }) => {
  await page.route('**/css/app.css', route => route.fulfill({ contentType: 'text/css', body: '' }));
  await gotoApp(page);
  await page.addStyleTag({ url: 'css/app.css?late' });
  await scopeToLongName(page);

  await page.setViewportSize({ width: 320, height: 800 });
  await expect(page.locator('#wordlist-bar #download-btn')).toHaveCount(0);
});
