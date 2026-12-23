import { test, expect } from '@playwright/test';
import { stubPublisherFetches, gotoApp, addTool } from './helpers.js';

const box = (page, key) => page.locator(`.tool-row input[data-key="${key}"]`);
const entries = page => page.locator('#entries-table-panel .search-match-1');

test.beforeEach(async ({ page }) => {
  await stubPublisherFetches(page);
  await gotoApp(page);
  await page.evaluate(() => window.__grawlixTest.addCustomWordlist({
    name: 'OddLetterTest', entries: ['she loves me', 'nine lives', 'elves'], scores: [50, 50, 50],
  }));
});

test('Letters narrows the results and survives a reload', async ({ page }) => {
  await addTool(page, 'interrupting_letter');
  await box(page, 'entry').fill('elves');
  await expect(entries(page)).toHaveText(['i', 'o']);
  await box(page, 'letters').fill('good cheer');
  await expect(entries(page)).toHaveText(['o']);
  await expect(page).toHaveURL(/interrupting_letter=elves&letters=good(%20|\+)cheer$/);

  await page.reload();
  await expect(box(page, 'letters')).toHaveValue('good cheer');
  await expect(entries(page)).toHaveText(['o']);
});

test('on a phone the name shortens and both boxes share its line', async ({ page }) => {
  await addTool(page, 'interrupting_letter');
  const row = page.locator('.tool-row[data-tool="interrupting_letter"]');
  const name = row.locator('.tool-row-name');
  expect(await name.innerText()).toBe('Interrupting letter');

  await page.setViewportSize({ width: 375, height: 812 });
  expect(await name.innerText()).toBe('Interrupting');
  const [entry, letters, remove] = await Promise.all(
    [box(page, 'entry'), box(page, 'letters'), row.locator('.tool-row-remove')].map(l => l.boundingBox()));
  expect(letters.y).toBe(entry.y);
  expect(entry.width).toBeGreaterThan(70);
  expect(letters.width).toBeGreaterThan(70);
  expect(entry.x + entry.width).toBeLessThan(letters.x);
  expect(letters.x + letters.width).toBeLessThan(remove.x);
  expect(remove.x + remove.width).toBeLessThanOrEqual(375);
});
