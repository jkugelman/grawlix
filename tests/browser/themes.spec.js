// Theme lists: bookmarking results into the current theme, and the panel that shows it.

import { test, expect, devices } from '@playwright/test';
import { stubPublisherFetches, gotoApp } from './helpers.js';

const ENTRIES = ['closing time', 'losing time', 'flight jacket', 'light jacket', 'listen', 'silent', 'enlist'];

async function setup(page, query = '') {
  await gotoApp(page, `/${query}`);
  await page.evaluate(e => window.__grawlixTest.addCustomWordlist({
    name: 'Src', entries: e, scores: e.map(() => 50),
  }), ENTRIES);
  await page.evaluate(() => window.__grawlixTest.pipelineIdle());
}

test.beforeEach(({ page }) => stubPublisherFetches(page));

const row = (page, entry) => page.locator(`.entry-row[data-entry="${entry}"]`);
const bookmark = at => at.locator('.bookmark');
const themeButton = page => page.locator('.theme-btn');
const panel = page => page.locator('#theme-panel');
const rows = page => panel(page).locator('.theme-row');
const saved = page => page.evaluate(() =>
  JSON.parse(localStorage.getItem('grawlix_themes')).themes.map(t => [t.name, t.rows.map(r => r.atoms.map(a => a.entry))]));
const pickTheme = async (page, name) => {
  await panel(page).locator('.theme-switch').click();
  await page.getByRole('menuitemradio', { name }).click();
};

test('the first bookmark starts a theme, and it survives a reload', async ({ page }) => {
  await setup(page);
  await bookmark(row(page, 'listen')).click();
  await expect(bookmark(row(page, 'listen'))).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#entry-panel')).toBeHidden();
  await expect(themeButton(page)).toContainText('1');

  await page.reload();
  await expect(bookmark(row(page, 'listen'))).toHaveAttribute('aria-pressed', 'true');
  await themeButton(page).click();
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page).locator('.score-badge')).toHaveText('50');
});

test('a second click takes the bookmark off', async ({ page }) => {
  await setup(page);
  await bookmark(row(page, 'listen')).click();
  await bookmark(row(page, 'listen')).click();
  await expect(bookmark(row(page, 'listen'))).toHaveAttribute('aria-pressed', 'false');
  expect((await saved(page))[0][1]).toEqual([]);
});

test('a transformed row is kept whole', async ({ page }) => {
  await setup(page, '?head_off=%3F');
  await bookmark(row(page, 'losingtime')).click();
  expect((await saved(page))[0][1]).toEqual([['closing time', 'losing time']]);
});

test('in a group, each entry has its own bookmark', async ({ page }) => {
  await setup(page, '?anagrams&all');
  const chain = page.locator('.group-chain', { hasText: 'silent' });
  await chain.hover();
  await bookmark(chain).click();
  await expect(page.locator('.group-chain .bookmark[aria-pressed="true"]')).toHaveCount(1);
  expect((await saved(page))[0][1]).toEqual([['silent']]);
});

test('a tuple is bookmarked as one row', async ({ page }) => {
  await setup(page, `?umiaq=${encodeURIComponent('cA;A')}`);
  await bookmark(page.locator('.tuple-row').first()).click();
  expect((await saved(page))[0][1]).toEqual([['closing time', 'losing time']]);
});

test('B bookmarks every selected row, then takes them all off', async ({ page }) => {
  await setup(page);
  await row(page, 'enlist').locator('.atom-len').click();
  await row(page, 'silent').locator('.atom-len').click({ modifiers: ['ControlOrMeta'] });
  await page.keyboard.press('b');
  await expect(page.locator('.bookmark[aria-pressed="true"]')).toHaveCount(2);
  await page.keyboard.press('b');
  await expect(page.locator('.bookmark[aria-pressed="true"]')).toHaveCount(0);
});

test('bookmarks follow the theme you switch to', async ({ page }) => {
  await setup(page);
  await bookmark(row(page, 'listen')).click();
  await themeButton(page).click();
  await panel(page).locator('.theme-name').fill('Anagrams');
  await pickTheme(page, 'New theme');
  await expect(panel(page).locator('.theme-name')).toBeFocused();
  await page.keyboard.type('Jackets');
  await expect(bookmark(row(page, 'listen'))).toHaveAttribute('aria-pressed', 'false');
  await bookmark(row(page, 'flightjacket')).click();
  expect(await saved(page)).toEqual([['Anagrams', [['listen']]], ['Jackets', [['flight jacket']]]]);

  await pickTheme(page, 'Anagrams');
  await expect(bookmark(row(page, 'listen'))).toHaveAttribute('aria-pressed', 'true');
  await expect(rows(page)).toContainText(['listen']);
});

test('the panel takes typed entries and notes, listed longest first', async ({ page }) => {
  await setup(page);
  await bookmark(row(page, 'listen')).click();
  await page.keyboard.press('Alt+b');
  await expect(panel(page).locator('.theme-add')).toBeFocused();
  await page.keyboard.type('not in any list');
  await page.keyboard.press('Enter');
  await expect(rows(page).locator('.theme-entry')).toHaveText(['not in any list', 'listen']);
  await panel(page).locator('.theme-notes').fill('needs a revealer');
  await page.reload();
  await themeButton(page).click();
  await expect(panel(page).locator('.theme-notes')).toHaveValue('needs a revealer');
});

test('removing an entry and deleting the theme can both be undone', async ({ page }) => {
  await setup(page);
  await bookmark(row(page, 'listen')).click();
  await themeButton(page).click();
  const undo = () => page.locator('.toast-action').last().click();

  await panel(page).locator('.theme-row-remove').click();
  await expect(rows(page)).toHaveCount(0);
  await undo();
  await expect(rows(page)).toHaveCount(1);

  await panel(page).locator('.theme-delete').click();
  await expect(bookmark(row(page, 'listen'))).toHaveAttribute('aria-pressed', 'false');
  await undo();
  await expect(rows(page)).toHaveCount(1);
});

test('an entry in the panel opens, and Escape closes only the entry', async ({ page }) => {
  await setup(page);
  await bookmark(row(page, 'listen')).click();
  await themeButton(page).click();
  await panel(page).locator('button.theme-entry').click();
  await expect(page.locator('#entry-panel .entry-input')).toHaveValue('listen');
  await page.keyboard.press('Escape');
  await expect(page.locator('#entry-panel')).toBeHidden();
  await expect(panel(page)).toBeVisible();
});

test('two tabs add to the same theme', async ({ page, context }) => {
  await setup(page);
  await bookmark(row(page, 'listen')).click();
  const other = await context.newPage();
  await stubPublisherFetches(other);
  await gotoApp(other);
  await expect(bookmark(row(other, 'listen'))).toHaveAttribute('aria-pressed', 'true');
  await bookmark(row(page, 'silent')).click();
  await expect(bookmark(row(other, 'silent'))).toHaveAttribute('aria-pressed', 'true');
  await bookmark(row(other, 'enlist')).click();
  await expect(themeButton(page)).toContainText('3');
});

test.describe('on a phone', () => {
  const { defaultBrowserType, ...phone } = devices['iPhone 13'];
  test.use(phone);
  test.skip(({ browserName }) => browserName === 'firefox', 'Firefox has no mobile emulation');

  test('a tap on the bookmark saves the row, and the open panel leaves results to tap', async ({ page }) => {
    await setup(page);
    await bookmark(row(page, 'closingtime')).tap();
    await expect(page.locator('#entry-panel')).toBeHidden();
    await themeButton(page).tap();
    await expect(rows(page)).toHaveCount(1);
    await bookmark(row(page, 'enlist')).tap();
    await expect(rows(page)).toHaveCount(2);
  });
});
