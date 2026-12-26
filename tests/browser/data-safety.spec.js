// What happens to the user's data when a save, a read, or the worker fails, and when
// two tabs are open. See docs/worker-protocol.md § The My Edits store.

import { test, expect } from '@playwright/test';
import { gotoApp, reloadApp, stubPublisherFetches, scopeTo } from './helpers.js';

const editNames = page => page.evaluate(() =>
  window.__grawlixTest.getWordlist('My Edits').entries.map(e => e.entry).sort());
const saveEdit = (page, raw, score = 80) => page.evaluate(([r, s]) =>
  window.__grawlixTest.saveMyEdit(r, r, s, ''), [raw, score]);
const storedNames = page => page.evaluate(() => {
  const key = window.getEditsWordlist().dbKey;
  return new Promise(resolve => {
    const req = window._db.transaction('data').objectStore('data').get('data_' + key);
    req.onsuccess = () => resolve((req.result ?? '').split('\n').filter(Boolean).map(l => l.split(';')[0].toLowerCase()).sort());
  });
});

// Gives the worker a switch for making its database writes abort, as a full disk does,
// or its next result fail to send. Workers started later begin in the same state.
async function faultyWorker(page) {
  let fault = 'none';
  await page.route(/\/src\/engine\/worker\.js/, async route => {
    const response = await route.fetch();
    await route.fulfill({ response, body: `
      let __fault = ${JSON.stringify(fault)};
      const __faults = new BroadcastChannel('test-faults');
      __faults.onmessage = e => { if (e.data.set) { __fault = e.data.set; __faults.postMessage({ ack: __fault }); } };
      const __put = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function (...args) {
        const req = __put.apply(this, args);
        if (__fault === 'writes') req.onsuccess = () => this.transaction.abort();
        return req;
      };
      const __post = self.postMessage.bind(self);
      self.postMessage = (msg, ...rest) => {
        if (__fault === 'result' && msg?.type === 'result') { __fault = 'none'; throw new Error('cannot send'); }
        __post(msg, ...rest);
      };
      ${await response.text()}` });
  });
  return async next => {
    fault = next;
    await page.evaluate(set => new Promise(resolve => {
      const faults = new BroadcastChannel('test-faults');
      faults.onmessage = e => { if (e.data.ack === set) { faults.close(); resolve(); } };
      faults.postMessage({ set });
    }), next);
  };
}

test.beforeEach(async ({ context }) => { await stubPublisherFetches(context); });
// A restarted worker can still be loading through faultyWorker's route when a test ends.
test.afterEach(async ({ page }) => { await page.unrouteAll({ behavior: 'ignoreErrors' }); });

test.describe('two tabs', () => {
  async function openTwo(page, context) {
    await gotoApp(page);
    const other = await context.newPage();
    await gotoApp(other);
    return other;
  }

  test('each tab shows and keeps the other’s edits', async ({ page, context }) => {
    const other = await openTwo(page, context);
    await saveEdit(page, 'ALPHA');
    await expect.poll(() => editNames(other)).toEqual(['alpha']);
    await saveEdit(other, 'BRAVO');
    await expect.poll(() => editNames(page)).toEqual(['alpha', 'bravo']);
    await expect(page.locator('#vs-host .entry-row', { hasText: 'BRAVO' })).toBeVisible();

    await reloadApp(page);
    expect(await editNames(page)).toEqual(['alpha', 'bravo']);
  });

  test('edits saved at the same moment are all stored', async ({ page, context }) => {
    const other = await openTwo(page, context);
    await Promise.all([
      saveEdit(page, 'ALPHA'), saveEdit(other, 'BRAVO'),
      saveEdit(page, 'CHARLIE'), saveEdit(other, 'DELTA'),
    ]);
    const all = ['alpha', 'bravo', 'charlie', 'delta'];
    await expect.poll(() => storedNames(page)).toEqual(all);
    await expect.poll(() => editNames(page)).toEqual(all);
    await expect.poll(() => editNames(other)).toEqual(all);
  });

  test('a delete in one tab is not undone by an edit in the other', async ({ page, context }) => {
    const other = await openTwo(page, context);
    await saveEdit(page, 'ALPHA');
    await expect.poll(() => editNames(other)).toEqual(['alpha']);
    await page.evaluate(() => window.__grawlixTest.deleteMyEdit('ALPHA'));
    await expect.poll(() => editNames(other)).toEqual([]);
    await saveEdit(other, 'BRAVO');
    await expect.poll(() => storedNames(page)).toEqual(['bravo']);
  });

  test('a list added in one tab survives a settings change in the other', async ({ page, context }) => {
    const other = await openTwo(page, context);
    await page.evaluate(() => window.__grawlixTest.addCustomWordlist({ name: 'Mine', scores: [50], entries: ['ZEBRA'] }));
    const names = p => p.evaluate(() => window.state.sources.map(s => s.name));
    await expect.poll(() => names(other)).toContain('Mine');
    await expect(other.locator('#vs-host .entry-row', { hasText: 'ZEBRA' })).toBeVisible();

    await other.evaluate(() => window.__grawlixTest.setRescoreRules('Mine', [{ query: 'score: 50', output: '75' }]));
    await expect.poll(() => page.evaluate(() => window.state.sources.find(s => s.name === 'Mine').rescoreRules[0]?.output)).toBe('75');

    await reloadApp(page);
    expect(await names(page)).toContain('Mine');
  });

  test('a list deleted in one tab goes from the other, which leaves its scope', async ({ page, context }) => {
    const other = await openTwo(page, context);
    await page.evaluate(() => window.__grawlixTest.addCustomWordlist({ name: 'Mine', scores: [50], entries: ['ZEBRA'] }));
    await expect.poll(() => other.evaluate(() => window.state.sources.some(s => s.name === 'Mine'))).toBe(true);
    await scopeTo(other, 'Mine');

    await page.evaluate(() => {
      window.state.sources = window.state.sources.filter(s => s.name !== 'Mine');
      window.persistMeta();
    });
    await expect(other.locator('#wordlist-bar .wls-trigger')).toContainText('All Wordlists');
    expect(await other.evaluate(() => window.state.sources.some(s => s.name === 'Mine'))).toBe(false);
  });
});

test.describe('failed saves', () => {
  test('a failed edit save says so, and Retry saves it', async ({ page }) => {
    const setFault = await faultyWorker(page);
    await gotoApp(page);
    await setFault('writes');
    await saveEdit(page, 'ALPHA');
    const notice = page.locator('.notice');
    await expect(notice).toContainText('Couldn’t save your latest edits');
    expect(await storedNames(page)).toEqual([]);

    await setFault('none');
    await notice.locator('.toast-action').click();
    await expect(notice).toHaveCount(0);
    expect(await storedNames(page)).toEqual(['alpha']);
  });

  test('an unsaved edit survives the worker crashing', async ({ page }) => {
    const setFault = await faultyWorker(page);
    await gotoApp(page);
    await setFault('writes');
    await saveEdit(page, 'ALPHA');
    await expect(page.locator('.notice')).toBeVisible();
    await setFault('none');
    await page.evaluate(() => window.__grawlixTest.forceWorkerCrashForTest());
    await expect.poll(() => storedNames(page)).toEqual(['alpha']);
  });

  test('an unsaved edit survives giving up on the worker', async ({ page }) => {
    const setFault = await faultyWorker(page);
    await gotoApp(page);
    await setFault('writes');
    await saveEdit(page, 'ALPHA');
    await expect(page.locator('.notice')).toBeVisible();
    await page.evaluate(() => {
      window.__grawlixTest.forceWorkerCrashForTest();
      window.__grawlixTest.forceWorkerCrashForTest();
    });
    await expect.poll(() => storedNames(page)).toEqual(['alpha']);
  });

  test('a failed clear leaves My Edits alone', async ({ page }) => {
    await gotoApp(page);
    await saveEdit(page, 'ALPHA');
    await expect.poll(() => storedNames(page)).toEqual(['alpha']);
    await scopeTo(page, 'My Edits');
    await page.evaluate(() => {
      const put = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function (...args) {
        const req = put.apply(this, args);
        req.onsuccess = () => this.transaction.abort();
        return req;
      };
      window.WordlistActions.action('clear');
    });
    await page.locator('#btn-confirm-ok').click();
    await expect(page.locator('#toast-container')).toContainText('Couldn’t save My Edits');
    expect(await editNames(page)).toEqual(['alpha']);
  });

  test('settings that do not fit in storage say so', async ({ page }) => {
    await gotoApp(page);
    await page.evaluate(() => {
      const proto = Object.getPrototypeOf(localStorage);
      window.__setItem = proto.setItem;
      proto.setItem = () => { throw new DOMException('full', 'QuotaExceededError'); };
      window.persistMeta();
    });
    const notice = page.locator('.notice');
    await expect(notice).toContainText('Couldn’t save your settings');
    await page.evaluate(() => { Object.getPrototypeOf(localStorage).setItem = window.__setItem; });
    await notice.locator('.toast-action').click();
    await expect(notice).toHaveCount(0);
  });
});

test('a failed read at startup changes nothing and offers a reload', async ({ page }) => {
  await page.addInitScript(() => {
    const get = IDBObjectStore.prototype.get;
    IDBObjectStore.prototype.get = function (key) {
      const req = get.call(this, key);
      if (localStorage.getItem('test_failReads') && String(key).startsWith('data_')) this.transaction.abort();
      return req;
    };
  });
  await gotoApp(page);
  await saveEdit(page, 'ALPHA');
  await expect.poll(() => storedNames(page)).toEqual(['alpha']);

  await page.evaluate(() => localStorage.setItem('test_failReads', '1'));
  await page.reload();
  const alert = page.locator('dialog[open]');
  await expect(alert).toContainText('couldn\'t read your saved wordlists');
  await page.evaluate(() => localStorage.removeItem('test_failReads'));
  await Promise.all([page.waitForEvent('load'), alert.locator('button', { hasText: 'OK' }).click()]);
  await page.evaluate(() => window.__grawlixTest.whenReady());
  expect(await editNames(page)).toEqual(['alpha']);
});

test('Reset empties the database while the worker has it open', async ({ page }) => {
  await gotoApp(page);
  await saveEdit(page, 'ALPHA');
  await expect.poll(() => storedNames(page)).toEqual(['alpha']);
  // Stops the reload, which closes the worker's connection and hides a blocked reset.
  const keysLeft = await page.evaluate(async () => {
    await window.Storage.reset();
    const open = () => new Promise((resolve, reject) => {
      const req = indexedDB.open('grawlix');
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
      setTimeout(() => reject(new Error('the database is still blocked')), 3000);
    });
    const db = await open();
    if (!db.objectStoreNames.contains('data')) return [];
    return new Promise(resolve => {
      const req = db.transaction('data').objectStore('data').getAllKeys();
      req.onsuccess = () => resolve(req.result);
    });
  });
  expect(keysLeft).toEqual([]);
});

test('a result the worker cannot send ends the run with a message', async ({ page }) => {
  const setFault = await faultyWorker(page);
  await gotoApp(page);
  await page.evaluate(() => window.__grawlixTest.addCustomWordlist({ name: 'Mine', scores: [50], entries: ['ZEBRA'] }));
  await setFault('result');
  await page.evaluate(() => { window.__grawlixTest.setStack([{ tool: 'search', params: { pattern: 'Z*' } }]); });
  await expect(page.locator('#toast-container')).toContainText('Something went wrong');
  await page.evaluate(() => window.__grawlixTest.pipelineIdle());

  await page.evaluate(() => window.__grawlixTest.setStack([{ tool: 'search', params: { pattern: 'ZEB*' } }]));
  await expect(page.locator('#vs-host .entry-row', { hasText: 'ZEBRA' })).toBeVisible();
});

test.describe('exports', () => {
  test.beforeEach(async ({ page }) => {
    await gotoApp(page);
    await page.evaluate(() => window.__grawlixTest.addCustomWordlist({ name: 'Mine', scores: [50], entries: ['ZEBRA'] }));
    await page.evaluate(() => window.__grawlixTest.pipelineIdle());
  });

  test('a slow export still gets its rows', async ({ page }) => {
    const csv = await page.evaluate(() => {
      const real = window.setTimeout;
      window.setTimeout = (fn, ms, ...args) => { if (ms === 5000) { fn(...args); return 0; } return real(fn, ms, ...args); };
      return window.__grawlixTest.exportText('csv');
    });
    expect(csv).toContain('ZEBRA');
  });

  test('an export with no rows to give shows an error and downloads nothing', async ({ page }) => {
    const downloads = [];
    page.on('download', d => downloads.push(d));
    await page.evaluate(() => {
      window.__grawlixTest.forceWorkerCrashForTest();
      window.__grawlixTest.forceWorkerCrashForTest();
      return window.exportCSV();
    });
    await expect(page.locator('#toast-container')).toContainText('Couldn’t get the results');
    expect(downloads).toEqual([]);
  });
});
