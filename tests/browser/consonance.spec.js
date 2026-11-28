import { test } from '@playwright/test';
import { stubPublisherFetches, gotoApp, expectVisible, expectGroups } from './helpers.js';

// Fictional words, absent from the real CMU dict, so their groups appear only if
// this stub (not the network) served the worker. Swap in real words and the suite
// silently passes against the live dict instead.
const DICT = [
  'zelph Z EH1 L F', 'zulph Z AH1 L F', 'selph S EH1 L F', 'zelv Z EH1 L V', 'quemb K W EH1 M B', '',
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
    name: 'ConsonanceTest',
    entries: ['zelph', 'zulph', 'selph', 'zelv', 'quemb'],
    scores: [50, 50, 50, 50, 50],
  }));
}

test('Loose merges voicing pairs; the Strict stop keeps them apart', async ({ page }) => {
  await gotoApp(page);
  await seed(page);
  await page.evaluate(() => window.__grawlixTest.setStack([{ tool: 'consonance', params: { entry: 'zelph' } }]));
  await expectVisible(page, ['selph', 'zelph', 'zelv', 'zulph']);

  const slider = page.locator('.tool-row-range input[type="range"]');
  await slider.fill('0');
  await expectVisible(page, ['zelph', 'zulph']);
});

test('all mode groups the wordlist by consonant sounds', async ({ page }) => {
  await gotoApp(page);
  await seed(page);
  await page.evaluate(() => window.__grawlixTest.setStack(
    [{ tool: 'consonance', grouped: true, params: { match: 'strict' } }]));
  await expectGroups(page, gs => gs.map(g => g.chains.map(c => c[0]).sort()),
    [['zelph', 'zulph']]);
});
