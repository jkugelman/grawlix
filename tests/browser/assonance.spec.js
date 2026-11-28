import { test } from '@playwright/test';
import { stubPublisherFetches, gotoApp, expectVisible, expectGroups } from './helpers.js';

// Fictional words, absent from the real CMU dict, so their groups appear only if
// this stub (not the network) served the worker. Swap in real words and the suite
// silently passes against the live dict instead.
const DICT = [
  'zelph Z EH1 L F', 'quemb K W EH1 M B', 'zolf Z AA1 L F', 'blawm B L AO1 M',
  'zelphit Z EH1 L F AH0 T', 'quembet K W EH1 M B IH0 T', '',
].join('\n');

test.beforeEach(async ({ page }) => {
  await stubPublisherFetches(page);
  await page.route(/cmudict\.dict/, route => route.fulfill({
    status: 200,
    contentType: 'text/plain',
    headers: { 'content-length': String(DICT.length) },
    body: DICT,
  }));
});

async function seed(page) {
  await page.evaluate(() => window.__grawlixTest.addCustomWordlist({
    name: 'AssonanceTest',
    entries: ['zelph', 'quemb', 'zolf', 'blawm', 'zelphit', 'quembet'],
    scores: [50, 50, 50, 50, 50, 50],
  }));
}

test('filters to entries with the typed entry’s vowel sounds', async ({ page }) => {
  await gotoApp(page);
  await seed(page);
  await page.evaluate(() => window.__grawlixTest.setStack([{ tool: 'assonance', params: { entry: 'blawm' } }]));
  await expectVisible(page, ['blawm', 'zolf']);

  await page.evaluate(() => window.__grawlixTest.setStack([{ tool: 'assonance', params: { entry: 'zelphit' } }]));
  await expectVisible(page, ['quembet', 'zelphit']);
  await page.evaluate(() => window.__grawlixTest.setStack(
    [{ tool: 'assonance', params: { entry: 'zelphit', match: 'strict' } }]));
  await expectVisible(page, ['zelphit']);
});

test('all mode groups the wordlist by vowel sounds', async ({ page }) => {
  await gotoApp(page);
  await seed(page);
  await page.evaluate(() => window.__grawlixTest.setStack([{ tool: 'assonance', grouped: true }]));
  await expectGroups(page, gs => gs.map(g => g.chains.map(c => c[0]).sort()).sort(),
    [['blawm', 'zolf'], ['quemb', 'zelph'], ['quembet', 'zelphit']]);
});
