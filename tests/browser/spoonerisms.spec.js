import { test, expect } from '@playwright/test';
import { stubPublisherFetches, gotoApp, expectVisible, expectGroups } from './helpers.js';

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

test('typing either entry finds the other', async ({ page }) => {
  // ZREE VOLE trades its ZR into VEEZ ROLE, whose Z and R sit in different
  // words and can't trade back.
  for (const [typed, other] of [['zree vole', 'veez role'], ['veez role', 'zree vole']]) {
    await page.evaluate(t => window.__grawlixTest.setStack([{ tool: 'spoonerisms', params: { entry: t, match: 'loose' } }]), typed);
    await expectVisible(page, [other]);
  }
});

test('all mode groups each pair', async ({ page }) => {
  await page.evaluate(() => window.__grawlixTest.setStack([{ tool: 'spoonerisms', grouped: true, params: { match: 'loose' } }]));
  await expectGroups(page, gs => gs.map(g => g.chains.map(c => c[0]).sort()), [['flutterzy', 'zutterfly'], ['veez role', 'zree vole']]);
});

test('an added entry pairs once the edit rebuilds the index', async ({ page }) => {
  await page.evaluate(() => window.__grawlixTest.setStack([{ tool: 'spoonerisms', grouped: true, params: { match: 'loose' } }]));
  const pairs = gs => gs.map(g => g.chains.map(c => c[0]).sort()).sort();
  await expectGroups(page, pairs, [['flutterzy', 'zutterfly'], ['veez role', 'zree vole']]);
  // MAY ZO sorts ahead of the other pairs, shifting their rows: an index kept
  // past the edit would pair the wrong ones.
  await page.evaluate(() => window.__grawlixTest.saveMyEdit('may zo', 'may zo', 50));
  await expectGroups(page, pairs, [['flutterzy', 'zutterfly'], ['may zo', 'zay mo'], ['veez role', 'zree vole']]);
});

test('strict is the default, and its slider explains loose', async ({ page }) => {
  await page.evaluate(() => window.__grawlixTest.saveMyEdit('may zo', 'may zo', 50));
  await page.evaluate(() => window.__grawlixTest.setStack([{ tool: 'spoonerisms', grouped: true }]));
  await expectGroups(page, gs => gs.map(g => g.chains.map(c => c[0]).sort()), [['may zo', 'zay mo']]);
  await page.evaluate(() => window.__grawlixTest.setStack([{ tool: 'spoonerisms', params: { entry: 'zay mo' } }]));
  await expectVisible(page, ['may zo']);
  await page.locator('.tool-row input[type="range"]').focus();
  await expect(page.locator('.popup-help.open')).toContainText('across the spaces');
});
