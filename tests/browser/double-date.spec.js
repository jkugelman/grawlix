// Double date: the two-line partner control (flip, shared-partner placeholder) and
// its three-lane results. See docs/design.md § Double date.

import { test, expect } from '@playwright/test';
import { stubPublisherFetches, gotoApp, addTool, expectGroups } from './helpers.js';

const lanes = gs => gs.map(g => g.chains.map(c => c[0]).join(' | ')).sort();
const term = (page, key) => page.locator(`.term-side input[data-key="${key}"]`);
const flip = (page, key) => page.locator(`.term-side-flip[data-key="${key}"]`);

test.beforeEach(async ({ page }) => {
  await stubPublisherFetches(page);
  await gotoApp(page);
  await page.evaluate(() => window.__grawlixTest.addCustomWordlist({
    name: 'DateTest',
    entries: ['green light', 'greenhouse', 'lighthouse', 'work light', 'housework', 'fast food', 'fastball', 'food chain'],
    scores: [50, 50, 50, 50, 50, 50, 50, 50],
  }));
});

test('one partner serves both words until the second box is filled', async ({ page }) => {
  await addTool(page, 'double_date');
  await term(page, 'first').fill('house');
  await expect(term(page, 'second')).toHaveAttribute('placeholder', 'house');
  await expectGroups(page, lanes, ['green light | greenhouse | lighthouse']);

  await term(page, 'first').fill('ball');
  await term(page, 'second').fill('chain');
  await expectGroups(page, lanes, ['fast food | fastball | food chain']);
});

test('⇄ moves the partner to the other side of its word and survives a reload', async ({ page }) => {
  await addTool(page, 'double_date');
  await term(page, 'first').fill('house');
  const box = term(page, 'first'), word = page.locator('.term-side-word').first();
  const x = async loc => (await loc.boundingBox()).x;
  expect(await x(word)).toBeLessThan(await x(box));
  expect(await x(box)).toBeLessThan(await x(flip(page, 'first-side')));

  await flip(page, 'first-side').click();
  expect(await x(box)).toBeLessThan(await x(word));
  expect(await x(word)).toBeLessThan(await x(flip(page, 'first-side')));
  await expectGroups(page, lanes, ['work light | housework | lighthouse']);
  await expect(page).toHaveURL(/double_date=house&first-side=before$/);

  await page.reload();
  await expect(page.locator('.term-side').first()).toHaveAttribute('data-side', 'before');
  await expect(term(page, 'first')).toHaveValue('house');
  await expectGroups(page, lanes, ['work light | housework | lighthouse']);
});

test('both lines fit a phone without clipping the remove button', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await addTool(page, 'double_date');
  const row = page.locator('.tool-row[data-tool="double_date"]');
  const right = async loc => { const b = await loc.boundingBox(); return b.x + b.width; };
  expect(await right(row.locator('.tool-row-remove'))).toBeLessThanOrEqual(375);
  for (const key of ['first', 'second']) {
    const b = await term(page, key).boundingBox();
    expect(b.width).toBeGreaterThan(90);
    expect(b.x + b.width).toBeLessThanOrEqual((await row.locator('.tool-row-remove').boundingBox()).x);
  }
});
