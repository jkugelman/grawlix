import { test, expect } from '@playwright/test';
import { stubPublisherFetches, gotoApp, addTool, expectVisible, toggleInvert } from './helpers.js';

test.beforeEach(async ({ page }) => {
  await stubPublisherFetches(page);
  await gotoApp(page);
  await page.evaluate(() => window.__grawlixTest.addCustomWordlist({
    name: 'InvertTest',
    entries: ['cat', 'cot', 'cut', 'dog', 'level'],
    scores: [60, 55, 50, 45, 40],
  }));
});

const bar       = page => page.locator('.search-bar');
const barLabel  = page => page.locator('.search-bar > .tool-label');
const tip       = page => page.locator('.tool-tip');
const invertBtn = page => tip(page).getByRole('button', { name: 'Invert results' });
const url = page => new URL(page.url()).search;

test('the Search bar\'s card inverts the filter and marks the URL, and stays up', async ({ page }) => {
  await page.fill('.search-bar input[data-key="pattern"]', 'c?t');
  await expectVisible(page, ['cat', 'cot', 'cut']);

  await barLabel(page).click();
  await expect(invertBtn(page)).toHaveAttribute('aria-pressed', 'false');
  await invertBtn(page).click();
  await expectVisible(page, ['dog', 'level']);
  expect(url(page)).toContain('not');
  await expect(invertBtn(page)).toHaveAttribute('aria-pressed', 'true');
  await expect(bar(page)).toHaveClass(/inverted/);
  await expect(bar(page)).toHaveAttribute('aria-label', 'Search, inverted');

  await invertBtn(page).click();
  await expectVisible(page, ['cat', 'cot', 'cut']);
  expect(url(page)).not.toContain('not');
  await expect(invertBtn(page)).toHaveAttribute('aria-pressed', 'false');
  await expect(bar(page)).not.toHaveClass(/inverted/);
  await expect(bar(page)).toHaveAttribute('aria-label', 'Search');
});

test('a `not` URL boots inverted', async ({ page }) => {
  await gotoApp(page, '?search=c%3Ft&not');
  await expectVisible(page, ['dog', 'level']);
  await expect(bar(page)).toHaveClass(/inverted/);
  await barLabel(page).click();
  await expect(invertBtn(page)).toHaveAttribute('aria-pressed', 'true');
});

test('with several rows, the card inverts its own', async ({ page }) => {
  await addTool(page, 'regex');
  await addTool(page, 'isograms');
  await expectVisible(page, ['cat', 'cot', 'cut', 'dog']);
  await toggleInvert(page, '.tool-row[data-tool="isograms"]');
  await expectVisible(page, ['level']);
  await expect(page.locator('.inverted')).toHaveCount(1);
  await expect(page.locator('.tool-row[data-tool="isograms"]')).toHaveClass(/inverted/);
});

test('only a filter in the stack offers to invert', async ({ page }) => {
  await addTool(page, 'remove');
  await page.locator('.tool-row > .tool-label').click();
  await expect(tip(page)).toBeVisible();
  await expect(invertBtn(page)).toHaveCount(0);
  await page.locator('#tool-bar .tool-bar-favorite[data-tool="regex"]').hover();
  await expect(tip(page).getByRole('button', { name: 'Add Regex' })).toBeVisible();
  await expect(invertBtn(page)).toHaveCount(0);
});

// The mutual exclusion: Search's kind is params-derived, so a replacement makes the
// row a transform mid-keystroke. The flag has to clear, or the URL keeps a `not` no
// stage honors and the row shows a mode it isn't in.
test('opening the replace field clears invert and disables the button', async ({ page }) => {
  await page.fill('.search-bar input[data-key="pattern"]', 'c?t');
  await toggleInvert(page);
  expect(url(page)).toContain('not');

  await page.locator('.search-bar .find-replace-caret').click();
  expect(url(page)).not.toContain('not');
  expect(url(page)).toContain('replace=');
  await expect(bar(page)).not.toHaveClass(/inverted/);

  await page.fill('.search-bar .tool-row-replace input', 'zzz');
  await barLabel(page).click();
  await expect(invertBtn(page)).toBeDisabled();
  await expect(invertBtn(page)).toHaveAttribute('aria-pressed', 'false');
});

test('the keyboard can open a row\'s card, invert, and get back out', async ({ page }) => {
  await page.fill('.search-bar input[data-key="pattern"]', 'c?t');
  await barLabel(page).focus();
  await page.keyboard.press('Enter');
  await expect(tip(page).getByRole('button', { name: 'Favorite' })).toBeFocused();
  await invertBtn(page).focus();
  await page.keyboard.press('Enter');
  await expectVisible(page, ['dog', 'level']);
  await expect(invertBtn(page)).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(tip(page)).toBeHidden();
  await expect(barLabel(page)).toBeFocused();

  await page.keyboard.press('Space');
  await invertBtn(page).focus();
  await page.keyboard.press('Tab');
  await expect(tip(page)).toBeHidden();
  await expect(barLabel(page)).toBeFocused();
});
