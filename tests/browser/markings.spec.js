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
        if (m !== next || m !== (r.before ?? 0) || (m > 0 && r.norm !== prev)) wrong++;
        next = r.after ? m + 1 : 0;
        prev = r.norm;
      }
      return { wrong, total: rows.length };
    });
    expect(bad).toEqual({ wrong: 0, total: 6 * 5 ** 5 });
  }
});

test.describe('the score filter and the words a row needs', () => {
  const NEEDY = [{ tool: 'each_letter', params: { letter: 'a', needs: 'rest' } }];
  const SCORES = { banana: 50, bnana: 20, banna: 50, banan: 60, zap: 50, zp: 20 };
  const visible = page => page.evaluate(async () => {
    await window.__grawlixTest.pipelineIdle();
    const { rows } = await window.__grawlixTest.fetchWorkerRows(0, 100);
    return rows.filter(r => ['banana', 'zap'].includes(r.norm)).map(r => [r.norm, r.marking ?? 0]);
  });
  const setRange = (page, range) => page.evaluate(r => AppView.onScoreRange(r), range);

  async function needy(page) {
    await setup(page, [], []);
    await page.evaluate(s => window.__grawlixTest.addCustomWordlist({ name: 'Needs', entries: Object.keys(s), scores: Object.values(s) }), SCORES);
    await page.evaluate(s => window.__grawlixTest.setStack(s), NEEDY);
  }

  test('hides a row whose word is out of range, and brings it back', async ({ page }) => {
    await needy(page);
    await setRange(page, '1+');
    await expect.poll(() => visible(page)).toEqual([['banana', 0], ['banana', 1], ['banana', 2], ['zap', 0]]);
    await setRange(page, '50+');
    await expect.poll(() => visible(page)).toEqual([['banana', 1], ['banana', 2]]);
    await setRange(page, '1+');
    await expect.poll(() => visible(page)).toHaveLength(4);
  });

  test('rescoring a word brings back the rows that need it', async ({ page }) => {
    await needy(page);
    await setRange(page, '50+');
    await expect.poll(() => visible(page)).toHaveLength(2);
    await page.evaluate(() => window.__grawlixTest.rescoreFrom({ norm: 'bnana', display: 'bnana' }, 60));
    await expect.poll(() => visible(page)).toEqual([['banana', 0], ['banana', 1], ['banana', 2]]);
  });

  test('exports still list an entry whose first row is hidden', async ({ page }) => {
    await needy(page);
    await setRange(page, '50+');
    await expect.poll(() => visible(page)).toHaveLength(2);
    await page.locator('.stats-bar-controls button').first().click();
    await expect(page.locator('.copy-popover [data-field="results"]')).toHaveValue(/BANANA/);
  });
});
