import { test, expect } from '@playwright/test';
import { stubPublisherFetches, gotoApp } from './helpers.js';

const TIERS = [{ input: '90', note: 'Great' }, { input: '50', note: 'Okay' }, { input: '10', note: 'Weak' }];

test.beforeEach(async ({ page }) => {
  await stubPublisherFetches(page);
});

async function setup(page, entries, stack = [{ tool: 'each_letter', params: { letter: 'a' } }]) {
  await gotoApp(page);
  await page.evaluate(t => window.__grawlixTest.setScoring(t), TIERS);
  await page.evaluate(() => window.__grawlixTest.installFixtureTools());
  await page.evaluate(e => window.__grawlixTest.addCustomWordlist({ name: 'Src', entries: e, scores: e.map(() => 50) }), entries);
  await page.evaluate(s => window.__grawlixTest.setStack(s), stack);
  await page.evaluate(() => window.__grawlixTest.pipelineIdle());
}

const row = (page, i) => page.locator(`.entry-row[data-idx="${i}"]`);
const selectedRows = page => page.locator('.entry-row.selected').evaluateAll(els => els.map(e => +e.dataset.idx).sort((a, b) => a - b));
const myEdits = page => page.evaluate(() => window.__grawlixTest.getWordlist('My Edits').entries);

test('each row marks its own spot, selects alone, and counts as a result', async ({ page }) => {
  await setup(page, ['alpha', 'banana', 'cat']);
  await expect(page.locator('.entry-row .atom-entry')).toHaveCount(6);
  await expect(page.locator('.stat-entries')).toContainText('Results');
  await expect(page.locator('.stat-entries .stat-value')).toHaveText('6');

  await row(page, 3).locator('.atom-len').click();
  await expect.poll(() => selectedRows(page)).toEqual([3]);
  await page.keyboard.press('ArrowDown');
  await expect.poll(() => selectedRows(page)).toEqual([4]);
  await page.keyboard.press('Shift+ArrowDown');
  await expect.poll(() => selectedRows(page)).toEqual([4, 5]);
});

test('rescoring two rows of one entry edits it once and keeps both selected', async ({ page }) => {
  await setup(page, ['banana', 'cat']);
  await row(page, 1).locator('.atom-len').click();
  await page.keyboard.press('Shift+ArrowDown');
  await expect.poll(() => selectedRows(page)).toEqual([1, 2]);
  await page.keyboard.press('Alt+Digit2');
  for (const i of [0, 1, 2]) await expect(row(page, i).locator('.atom-score')).toHaveText('90');
  await expect(row(page, 3).locator('.atom-score')).toHaveText('50');
  expect((await myEdits(page)).length).toBe(1);
  await expect.poll(() => selectedRows(page)).toEqual([1, 2]);
});

test('Next and Prev in the panel step by entry', async ({ page }) => {
  await setup(page, ['alpha', 'banana', 'cat']);
  await row(page, 3).locator('.atom-entry').click();
  const input = page.locator('#entry-panel input').first();
  await expect(input).toHaveValue('banana');
  await page.locator('#entry-panel .entry-panel-next').click();
  await expect(input).toHaveValue('cat');
  await expect(page.locator('#entry-panel .entry-panel-next')).toBeDisabled();
  await page.locator('#entry-panel .entry-panel-prev').click();
  await expect(input).toHaveValue('banana');
  await page.locator('#entry-panel .entry-panel-prev').click();
  await expect(input).toHaveValue('alpha');
  await expect(page.locator('#entry-panel .entry-panel-prev')).toBeDisabled();
});

test('exports and the Copy preview list a repeated entry once', async ({ page }) => {
  await setup(page, ['banana', 'cat', 'papaya', 'salad', 'tart', 'wall', 'zap', 'dog']);
  await page.locator('.stats-bar-controls button').first().click();
  const preview = page.locator('.copy-popover [data-field="results"]');
  await expect(preview).toHaveValue(/^6 BANANA\n3 CAT\n6 PAPAYA\n5 SALAD\n4 TART\n\+2 more$/);
});

test('a streamed list keeps every entry\'s rows together and in order', async ({ page }) => {
  const letters = 'abcde';
  const entries = Array.from({ length: 5 ** 6 }, (_, i) => [...i.toString(5).padStart(6, '0')].map(d => letters[d]).join(''));
  await setup(page, entries);
  for (const sort of ['entry', 'length']) {
    await page.evaluate(s => window.__grawlixTest.applySort(s, 'desc'), sort);
    const bad = await page.evaluate(async () => {
      const T = window.__grawlixTest;
      const { rows } = await T.fetchWorkerRows(0, 40000);
      let next = 0, prev = null, wrong = 0;
      for (const r of rows) {
        const m = r.marking ?? 0;
        if (m !== next || (m > 0 && r.norm !== prev)) wrong++;
        next = m + 1 === (r.markings ?? 1) ? 0 : m + 1;
        prev = r.norm;
      }
      return { wrong, total: rows.length };
    });
    expect(bad).toEqual({ wrong: 0, total: 6 * 5 ** 5 });
  }
});
