import { test, expect } from '@playwright/test';
import { stubPublisherFetches, gotoApp, toggleInvert } from './helpers.js';

// Fictional words: with real ones the suite would silently pass against the
// live dictionary instead of the stub.
const DICT = [
  'zree Z R IY1', 'vole V OW1 L', 'veez V IY1 Z', 'role R OW1 L',
  'zutterfly Z AH1 T ER0 F L AY2', 'flutterzy F L AH1 T ER0 Z AY2', 'zork Z AO1 R K',
  'zay Z EY1', 'mo M OW1', 'may M EY1', 'zo Z OW1', 'zoe Z OW1', '',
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

// The worker picks which side leads, so compare each pair sorted.
const expectPairs = (page, pairs) => expect.poll(() => page.evaluate(async () =>
  (await window.__grawlixTest.getVisibleEntries()).map(r => [r].flat().sort().join(' ↔ ')).sort())).toEqual(pairs);

test('shows each pair on one row', async ({ page }) => {
  await page.evaluate(() => window.__grawlixTest.setStack([{ tool: 'spoonerisms', params: { match: 'loose' } }]));
  await expectPairs(page, ['flutterzy ↔ zutterfly', 'veez role ↔ zree vole']);
  await expect(page.locator('.entry-row')).toHaveCount(2);
  await expect(page.locator('.atom-glyph').first()).toHaveText('↔');
});

test('a length filter keeps a pair when either entry fits', async ({ page }) => {
  await page.evaluate(() => window.__grawlixTest.saveMyEdit('may zoe', 'may zoe', 50));
  await page.evaluate(() => window.__grawlixTest.setStack([{ tool: 'spoonerisms', params: { match: 'strict' } }]));
  for (const [length, pairs] of [['5', ['may zoe ↔ zay mo']], ['6', ['may zoe ↔ zay mo']], ['7', []]]) {
    await page.locator('#length-range-input').fill(length);
    await expectPairs(page, pairs);
  }
});

test('an added entry pairs once the edit rebuilds the index', async ({ page }) => {
  await page.evaluate(() => window.__grawlixTest.setStack([{ tool: 'spoonerisms', params: { match: 'loose' } }]));
  await expectPairs(page, ['flutterzy ↔ zutterfly', 'veez role ↔ zree vole']);
  // MAY ZO sorts ahead of the other pairs, shifting their rows: an index kept
  // past the edit would pair the wrong ones.
  await page.evaluate(() => window.__grawlixTest.saveMyEdit('may zo', 'may zo', 50));
  await expectPairs(page, ['flutterzy ↔ zutterfly', 'may zo ↔ zay mo', 'veez role ↔ zree vole']);
});

test('strict pairs whole words, and the slider explains loose', async ({ page }) => {
  await page.evaluate(() => window.__grawlixTest.saveMyEdit('may zo', 'may zo', 50));
  await page.evaluate(() => window.__grawlixTest.setStack([{ tool: 'spoonerisms', params: { match: 'strict' } }]));
  await expectPairs(page, ['may zo ↔ zay mo']);
  await page.locator('.tool-row input[type="range"]').focus();
  await expect(page.locator('.popup-help.open')).toContainText('across the spaces');
});

test('DIY is the default and marks the letters that can trade, and the slider switches back to pairs', async ({ page }) => {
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
  await expectPairs(page, ['may zo ↔ zay mo']);
});

test('the slider pairs even while a ✱ tool is on', async ({ page }) => {
  await page.evaluate(() => window.__grawlixTest.setStack([
    { tool: 'spoonerisms', params: { match: 'diy' } }, { tool: 'anagrams', grouped: true }]));
  const slider = page.locator('.tool-row input[type="range"]');
  await slider.fill('0');
  await expect(slider).toHaveValue('0');
  await expect(page).toHaveURL(/spoonerisms=strict/);
});

test('"not" lists the phrases with no swap to make', async ({ page }) => {
  await page.evaluate(() => window.__grawlixTest.addCustomWordlist({ name: 'Words', entries: ['may', 'zo'], scores: [50, 30] }));
  await page.evaluate(() => window.__grawlixTest.setStack([{ tool: 'spoonerisms', params: { match: 'diy' } }]));
  await expect(page.locator('.atom-entry')).toHaveText(['zay mo']);
  await toggleInvert(page, '.tool-row');
  await expect(page.locator('.atom-entry')).toHaveText(['flutterzy', 'may', 'veez role', 'zo', 'zork', 'zree vole', 'zutterfly']);
});

// ─── The selected row's phrases ──────────────────────

const row = (page, i) => page.locator(`.entry-row[data-idx="${i}"]`);
const rowGaps = page => page.locator('.entry-row').evaluateAll(els => {
  const boxes = els.map(e => e.getBoundingClientRect()).sort((a, b) => a.top - b.top);
  return boxes.slice(1).map((b, i) => Math.round(b.top - boxes[i].bottom));
});

async function diy(page) {
  await page.evaluate(() => window.__grawlixTest.addCustomWordlist({
    name: 'Words', entries: ['may', 'zo', 'vee', 'rezz', 'may zo', 'zay mo zork'], scores: [50, 30, 50, 50, 50, 50],
  }));
  await page.evaluate(() => window.__grawlixTest.setStack([{ tool: 'spoonerisms', params: { match: 'diy' } }]));
  await page.evaluate(() => window.__grawlixTest.pipelineIdle());
}

test('the selected row opens a line with its new phrases, and the arrows carry it along', async ({ page }) => {
  await diy(page);
  await expect(page.locator('.entry-row .atom-entry')).toHaveText(['zay mo', 'zay mo zork']);
  await expect(page.locator('.row-phrases')).toHaveCount(0);

  await row(page, 0).locator('.atom-len').click();
  await expect(page.locator('.row-phrase')).toHaveText(['may zo']);
  await expect(page.locator('.row-phrase [class^="hl-"], .row-phrase mark')).toHaveText(['may', 'zo']);
  expect(await rowGaps(page)).toEqual([0]);

  await page.keyboard.press('ArrowDown');
  await expect(row(page, 1).locator('.row-phrase')).toHaveText(['may zo zork']);
  await expect(page.locator('.row-phrases')).toHaveCount(1);
  expect(await rowGaps(page)).toEqual([0]);

  await page.keyboard.press('Shift+ArrowUp');
  await expect(page.locator('.entry-row.selected')).toHaveCount(2);
  await expect(page.locator('.row-phrases')).toHaveCount(0);
});

test('a click on the phrase line stays on its row', async ({ page }) => {
  await diy(page);
  await row(page, 0).locator('.atom-len').click();
  await page.locator('.row-phrase').click();
  await expect(row(page, 0)).toHaveClass(/selected/);
  await expect(page.locator('.entry-row.selected')).toHaveCount(1);
});
