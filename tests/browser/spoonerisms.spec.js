import { test, expect } from '@playwright/test';
import { stubPublisherFetches, gotoApp, expectGroups } from './helpers.js';

// Fictional words: with real ones the suite would silently pass against the
// live dictionary instead of the stub.
const DICT = [
  'zree Z R IY1', 'vole V OW1 L', 'veez V IY1 Z', 'role R OW1 L',
  'zutterfly Z AH1 T ER0 F L AY2', 'flutterzy F L AH1 T ER0 Z AY2', 'zork Z AO1 R K',
  'zay Z EY1', 'mo M OW1', 'may M EY1', 'zo Z OW1', '',
].join('\n');

test.beforeEach(async ({ page }) => {
  await stubPublisherFetches(page);
  await page.route(/cmudict\.dict/, route => route.fulfill({
    status: 200,
    contentType: 'text/plain',
    headers: { 'content-length': String(DICT.length) },
    body: DICT,
  }));
  await gotoApp(page);
  await page.evaluate(() => window.__grawlixTest.addCustomWordlist({
    name: 'SpoonTest',
    entries: ['zree vole', 'veez role', 'zutterfly', 'flutterzy', 'zork', 'zay mo'],
    scores: [50, 50, 50, 50, 50, 50],
  }));
});

test('groups each pair', async ({ page }) => {
  await page.evaluate(() => window.__grawlixTest.setStack([{ tool: 'spoonerisms', params: { match: 'loose' } }]));
  await expectGroups(page, gs => gs.map(g => g.chains.map(c => c[0]).sort()), [['flutterzy', 'zutterfly'], ['veez role', 'zree vole']]);
});

test('an added entry pairs once the edit rebuilds the index', async ({ page }) => {
  await page.evaluate(() => window.__grawlixTest.setStack([{ tool: 'spoonerisms', params: { match: 'loose' } }]));
  const pairs = gs => gs.map(g => g.chains.map(c => c[0]).sort()).sort();
  await expectGroups(page, pairs, [['flutterzy', 'zutterfly'], ['veez role', 'zree vole']]);
  // MAY ZO sorts ahead of the other pairs, shifting their rows: an index kept
  // past the edit would pair the wrong ones.
  await page.evaluate(() => window.__grawlixTest.saveMyEdit('may zo', 'may zo', 50));
  await expectGroups(page, pairs, [['flutterzy', 'zutterfly'], ['may zo', 'zay mo'], ['veez role', 'zree vole']]);
});

test('strict pairs whole words, and the slider explains loose', async ({ page }) => {
  await page.evaluate(() => window.__grawlixTest.saveMyEdit('may zo', 'may zo', 50));
  await page.evaluate(() => window.__grawlixTest.setStack([{ tool: 'spoonerisms', params: { match: 'strict' } }]));
  await expectGroups(page, gs => gs.map(g => g.chains.map(c => c[0]).sort()), [['may zo', 'zay mo']]);
  await page.locator('.tool-row input[type="range"]').focus();
  await expect(page.locator('.popup-help.open')).toContainText('across the spaces');
});

test('DIY is the default and marks the letters that can trade, and the slider switches back to groups', async ({ page }) => {
  await page.evaluate(() => window.__grawlixTest.addCustomWordlist({
    name: 'Words', entries: ['may', 'zo'], scores: [50, 30],
  }));
  await page.evaluate(() => window.__grawlixTest.saveMyEdit('may zo', 'may zo', 50));
  await page.evaluate(() => window.__grawlixTest.setStack([{ tool: 'spoonerisms' }]));
  const slider = page.locator('.tool-row input[type="range"]');
  await expect(slider).toHaveValue('2');
  await expect(page.locator('.atom-entry')).toHaveText(['zay mo']);
  await expect(page.locator('.atom-entry mark, .atom-entry [class^="hl-"]')).toHaveText(['z', 'ay', 'm', 'o']);
  await slider.fill('0');
  await expectGroups(page, gs => gs.map(g => g.chains.map(c => c[0]).sort()), [['may zo', 'zay mo']]);
});

test('the slider refuses a grouping stop while another tool groups', async ({ page }) => {
  await page.evaluate(() => window.__grawlixTest.setStack([
    { tool: 'spoonerisms', params: { match: 'diy' } }, { tool: 'anagrams', grouped: true }]));
  const slider = page.locator('.tool-row input[type="range"]');
  await slider.fill('0');
  await expect(slider).toHaveValue('2');
  await expect(page.getByText('Only one ✱ tool at a time')).toBeVisible();
});

test('"not" lists the phrases with no swap to make', async ({ page }) => {
  await page.evaluate(() => window.__grawlixTest.addCustomWordlist({ name: 'Words', entries: ['may', 'zo'], scores: [50, 30] }));
  await page.evaluate(() => window.__grawlixTest.setStack([{ tool: 'spoonerisms', params: { match: 'diy' } }]));
  await expect(page.locator('.atom-entry')).toHaveText(['zay mo']);
  await page.locator('.tool-row .tool-row-invert').first().click();
  await expect(page.locator('.atom-entry')).toHaveText(['flutterzy', 'may', 'veez role', 'zo', 'zork', 'zree vole', 'zutterfly']);
});
