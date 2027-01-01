import { test, expect } from '@playwright/test';
import { stubPublisherFetches, gotoApp, expectVisible } from './helpers.js';

// The marks are re-derived at render time, off the worker's retained result rather
// than the run that produced it, so only a real-worker render proves they survive.

const FREQS = { helen: -5, of: -2, troy: -5, time: -3, is: -2, short: -4, hot: -4, tis: -6 };
const LIST = {
  name: 'Phrases',
  entries: ['helenoftroy', 'Helen of Troy', 'helen of time', 'helen', 'of', 'troy',
            'HOT', 'TIS', 'timeisshort', 'the irate senator', 'time', 'is', 'short'],
  scores: [50, 50, 50, 50, 50, 50, 60, 60, 50, 50, 50, 50, 50],
};

const marksFor = (rows, text) => rows.find(r => r.text === text)?.marks;

function captureRows(page) {
  return page.evaluate(() => [
    ...document.querySelectorAll('#vs-host .entry-row:not(.skeleton) .atom-entry'),
  ].map(el => ({
    text: (el.textContent || '').trim(),
    marks: [...el.querySelectorAll('mark')].map(m => m.textContent),
  })));
}

// Seed the corpus AFTER the wordlist settles: that run has no tool declaring the
// unigram asset, so it evicts whatever was injected before it.
async function seed(page) {
  await gotoApp(page);
  await page.evaluate(w => window.__grawlixTest.addCustomWordlist(w), LIST);
  await page.evaluate(() => window.__grawlixTest.pipelineIdle());
  await page.evaluate(c => window.__grawlixTest.setWorkerUnigramCorpus(c), FREQS);
}

test.beforeEach(async ({ page }) => {
  await stubPublisherFetches(page);
});

test('the filter marks a run-together match and leaves a spaced one bare', async ({ page }) => {
  await seed(page);
  await page.evaluate(() => window.__grawlixTest.setStack([{ tool: 'initialisms', params: { word: 'hot' } }]));
  await expectVisible(page, ['helenoftroy', 'Helen of Troy', 'helen of time']);

  const rows = await captureRows(page);
  expect(marksFor(rows, 'helenoftroy')).toEqual(['h', 'o', 't']);
  expect(marksFor(rows, 'Helen of Troy')).toEqual([]);
  expect(marksFor(rows, 'helen of time')).toEqual([]);
});

const cells = page => page.locator('#vs-host .entry-row .atom-tool');

const sortBy = async (page, name) => {
  await page.locator('.col-tool .col-sort').click();
  await page.locator('.sort-menu-opt').getByText(name, { exact: true }).click();
};

test('all-mode lists one phrase per row beside its initialism', async ({ page }) => {
  await seed(page);
  await page.evaluate(() => window.__grawlixTest.setStack([{ tool: 'initialisms', grouped: true }]));
  await expectVisible(page, ['Helen of Troy', 'helen of time', 'helenoftroy', 'the irate senator', 'timeisshort']);
  await expect(page.locator('.entry-headers .col-tool')).toContainText('Initialism');
  await expect(cells(page)).toHaveText(['HOT60', 'HOT60', 'HOT60', 'TIS60', 'TIS60']);
  await expect(page).not.toHaveURL(/sort=/);

  const rows = await captureRows(page);
  expect(marksFor(rows, 'timeisshort')).toEqual(['t', 'i', 's']);
  expect(marksFor(rows, 'helenoftroy')).toEqual(['h', 'o', 't']);
  // Spaced, and its run-together form reads the same initials — so a mark here
  // would mean the tool marked what the spacing already shows.
  expect(marksFor(rows, 'Helen of Troy')).toEqual([]);
  expect(marksFor(rows, 'helen of time')).toEqual([]);

  const input = page.locator('#score-range-input');
  await sortBy(page, 'Initialism');
  await expect(page).toHaveURL(/sort=initialism(&|$)/);
  await sortBy(page, 'Initialism');
  await expect(page).toHaveURL(/sort=initialism:desc/);
  await expectVisible(page, ['the irate senator', 'timeisshort', 'Helen of Troy', 'helen of time', 'helenoftroy']);
  await expect(cells(page)).toHaveText(['TIS60', 'TIS60', 'HOT60', 'HOT60', 'HOT60']);

  // The phrases score 50 and the initialisms 60, so only the initialisms leave the range.
  await input.fill('1-55');
  await expectVisible(page, []);
});

test('typing a word drops the Initialism column', async ({ page }) => {
  await seed(page);
  await page.evaluate(() => window.__grawlixTest.setStack([{ tool: 'initialisms', grouped: true }]));
  await expect(page.locator('.entry-headers .col-tool')).toHaveCount(1);
  await page.evaluate(() => window.__grawlixTest.setStack([{ tool: 'initialisms', params: { word: 'hot' } }]));
  await expectVisible(page, ['helenoftroy', 'Helen of Troy', 'helen of time']);
  await expect(page.locator('.entry-headers .col-tool')).toHaveCount(0);
});

test('rescoring an initialism out of the range drops its phrases', async ({ page }) => {
  await seed(page);
  await page.evaluate(() => window.__grawlixTest.setStack([{ tool: 'initialisms', grouped: true }]));
  await page.locator('#score-range-input').fill('50+');
  await expectVisible(page, ['Helen of Troy', 'helen of time', 'helenoftroy', 'the irate senator', 'timeisshort']);
  await page.evaluate(() => window.__grawlixTest.rescoreFrom({ norm: 'tis', display: 'TIS' }, 20));
  await expectVisible(page, ['Helen of Troy', 'helen of time', 'helenoftroy']);
});

test('the Initialism column sorts by length and score, and its badge rescores the initialism', async ({ page }) => {
  await gotoApp(page);
  await page.evaluate(() => window.__grawlixTest.addCustomWordlist({
    name: 'Scored',
    entries: ['ATE', 'IRS', 'BE', 'a tall elm', 'inner rage sings', 'big easy'],
    scores: [30, 40, 50, 50, 50, 50],
  }));
  await page.evaluate(() => window.__grawlixTest.setStack([{ tool: 'initialisms', grouped: true }]));
  await expect(cells(page)).toHaveText(['ATE30', 'BE50', 'IRS40']);

  await sortBy(page, 'Initialism score');
  await expect(page).toHaveURL(/sort=initialism-score:desc/);
  await expect(cells(page)).toHaveText(['BE50', 'IRS40', 'ATE30']);

  // Rescoring from the badge writes the initialism, not the row's phrase, and re-sorts.
  await page.locator('.entry-row', { hasText: 'a tall elm' }).locator('.atom-tool .atom-score').click();
  await page.locator('.score-picker-opt').first().click();
  await expect(cells(page)).toHaveText(['ATE60', 'BE50', 'IRS40']);

  await sortBy(page, 'Initialism length');
  await expect(cells(page)).toHaveText(['BE50', 'ATE60', 'IRS40']);
});
