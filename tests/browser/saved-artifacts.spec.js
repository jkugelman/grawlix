// Saved artifacts: docs/worker-protocol.md § Saved artifacts. Nothing is saved without
// the bundle's build ids, so these run against dist only.

import { test, expect } from '@playwright/test';
import { stubPublisherFetches, gotoApp, reloadApp, expectVisible, expectGroups } from './helpers.js';

const DICT = ['road R OW1 D', 'rage R EY1 JH', 'code K OW1 D', 'page P EY1 JH', 'permit P ER0 M IH1 T', 'permit(2) P ER1 M IH2 T',
  'pie P AY1', 'tin T IH1 N', 'tie T AY1', 'pin P IH1 N', ''].join('\n');
const FREQS = { road: -3, rage: -3, code: -3, page: -3, arm: -3 };
const LIST = { name: 'Phrases', entries: ['roadrage', 'codepage', 'road', 'rage', 'code', 'page', 'arm', 'armrage', 'permit', 'pie tin', 'tie pin'], scores: Array(11).fill(50) };

const state = page => page.evaluate(() => window.__grawlixTest.artifactCacheState());
const setStack = (page, stack) => page.evaluate(s => window.__grawlixTest.setStack(s), stack);
const members = gs => gs.flatMap(g => g.chains.map(c => c[0])).sort();
const wholeWord = pattern => [{ tool: 'search', params: { pattern, mode: 'word' } }];

async function saveOn(page) {
  await page.evaluate(() => window.__grawlixTest.configureArtifactCacheForTest({ minMs: 0, save: true }));
}

async function cacheUnigrams(page) {
  await page.evaluate(freqs => new Promise((resolve, reject) => {
    const req = indexedDB.open('grawlix', 1);
    req.onerror = () => reject(req.error);
    req.onsuccess = () => {
      const tx = req.result.transaction('data', 'readwrite');
      tx.objectStore('data').put({ map: new Map(Object.entries(freqs)), minLog: -3 }, 'corpus_unigrams_decoded');
      tx.oncomplete = () => { req.result.close(); resolve(); };
      tx.onerror = () => reject(tx.error);
    };
  }), FREQS);
}

test.beforeEach(async ({ page }) => {
  await stubPublisherFetches(page);
  await page.route(/cmudict\.dict/, route => route.fulfill({
    status: 200, contentType: 'text/plain', headers: { 'content-length': String(DICT.length) }, body: DICT,
  }));
  await gotoApp(page);
  test.skip(!(await state(page)).canSave, 'unbundled site/ has no build ids');
  await cacheUnigrams(page);
  await saveOn(page);
  await page.evaluate(async w => {
    await window.__grawlixTest.addCustomWordlist(w);
    await window.__grawlixTest.syncWorkerConfig();
  }, LIST);
  await page.evaluate(() => window.__grawlixTest.pipelineIdle());
});

const expectSaved = (page, n) => expect.poll(() => state(page).then(s => s.saves), { timeout: 15000 }).toBeGreaterThanOrEqual(n);
// Configuring also clears the weak refs, or whether the disk is read depends on when the
// garbage collector last ran.
async function expectReleased(page) {
  await expect.poll(() => state(page).then(s => s.size), { timeout: 15000 }).toBe(0);
  await saveOn(page);
}

test('a saved table leaves memory, and a later search reads it back', async ({ page }) => {
  await expectSaved(page, 1);
  await expectReleased(page);
  const before = await state(page);
  await setStack(page, wholeWord('rage'));
  await expectVisible(page, ['armrage', 'rage', 'roadrage']);
  const after = await state(page);
  expect(after.loads).toBe(before.loads + 1);
  expect(after.saves).toBe(before.saves);
  expect(after.size).toBe(1);
});

test('an edit made while the table is on disk is read into it', async ({ page }) => {
  await expectSaved(page, 1);
  await expectReleased(page);
  await page.evaluate(() => window.__grawlixTest.createMyEntry('coderoad', 50));
  await page.evaluate(() => window.__grawlixTest.createMyEntry('mage', 50));
  await setStack(page, wholeWord('road'));
  await expectVisible(page, ['coderoad', 'road', 'roadrage']);
  await expectSaved(page, 2);
});

test('both indexes come back from disk with the same groups', async ({ page }) => {
  for (const [stack, expected] of [
    [[{ tool: 'spoonerisms', params: { match: 'loose' } }], ['pie tin', 'tie pin']],
    [[{ tool: 'stress_shift', params: { show: 'heteronyms' } }], ['permit']],
  ]) {
    const saves = (await state(page)).saves;
    await setStack(page, stack);
    await expectGroups(page, gs => [...new Set(members(gs))], expected);
    await expectSaved(page, saves + 1);
    await setStack(page, []);
    await expectReleased(page);
  }
  await reloadApp(page);
  await saveOn(page);
  await setStack(page, [{ tool: 'spoonerisms', params: { match: 'loose' } }]);
  await expectGroups(page, gs => [...new Set(members(gs))], ['pie tin', 'tie pin']);
  expect((await state(page)).loads).toBeGreaterThanOrEqual(2);
});
