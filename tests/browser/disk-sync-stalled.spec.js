// Chrome's File System Access backend can wedge so that every call on a saved
// handle never settles, silently. The targets are real OPFS handles because a
// page-made fake loses its methods to IDB's structured clone.

import { test, expect } from '@playwright/test';
import { stubPublisherFetches, gotoApp, reloadApp } from './helpers.js';

test.skip(({ browserName }) => browserName === 'webkit', 'WebKit cannot store a FileSystemHandle in IndexedDB');

test.beforeEach(async ({ page }) => {
  await stubPublisherFetches(page);
  await page.addInitScript(() => {
    window.showOpenFilePicker ??= async () => { throw new DOMException('', 'AbortError'); };
    window.showSaveFilePicker ??= async () => { throw new DOMException('', 'AbortError'); };
    if (localStorage.getItem('__test_wedgeFS') !== '1') return;
    const never = () => new Promise(() => {});
    for (const m of ['queryPermission', 'requestPermission', 'isSameEntry']) FileSystemHandle.prototype[m] = never;
    for (const m of ['getFile', 'createWritable']) FileSystemFileHandle.prototype[m] = never;
  });
});

async function seedSyncTargets(page) {
  await page.evaluate(async () => {
    const dir = await navigator.storage.getDirectory();
    const editsKey = window.getEditsWordlist().dbKey;
    const records = {
      'sync_main___merged__': { handle: await dir.getFileHandle('all-wordlists.txt', { create: true }) },
      ['sync_main_' + editsKey]: { handle: await dir.getFileHandle('my-edits.txt', { create: true }) },
    };
    await new Promise((resolve, reject) => {
      const tx = window._db.transaction('data', 'readwrite');
      for (const [k, v] of Object.entries(records)) tx.objectStore('data').put(v, k);
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
    localStorage.setItem('__test_wedgeFS', '1');
  });
}

const statuses = page => page.evaluate(() => [
  window.__grawlixTest.sync.status('All Wordlists'),
  window.__grawlixTest.sync.status('My Edits'),
]);

test.beforeEach(async ({ page }) => {
  await gotoApp(page);
  await seedSyncTargets(page);
  await reloadApp(page);
});

test('boot gets past a file-access backend that never answers', async ({ page }) => {
  await expect(page.locator('#splash-screen')).toHaveCount(0);
  expect(await statuses(page)).toEqual(['stalled', 'stalled']);

  const syncSign = page.locator('#wordlist-bar #sync-sign');
  await expect(syncSign).toContainText('Sync paused');
  await syncSign.click();
  await expect(page.locator('#sync-dialog')).toContainText("isn't responding");
});

test('an edit skips writing to a stalled file', async ({ page }) => {
  await page.evaluate(() => window.__grawlixTest.saveMyEdit('ABLE', 'ABLE', 80, ''));
  await page.evaluate(() => window.__grawlixTest.sync.flushWrites());
  expect(await statuses(page)).toEqual(['stalled', 'stalled']);
});
