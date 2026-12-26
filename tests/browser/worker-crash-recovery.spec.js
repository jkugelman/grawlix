import { test, expect } from '@playwright/test';
import { stubPublisherFetches, gotoApp } from './helpers.js';

// Crash recovery: a crashed worker has no main-thread corpus to fall back onto, so
// the client respawns the worker, has it rebuild its owned corpus from IDB, and
// re-dispatches the in-flight run. After MAX_CRASHES it latches workerUnavailable
// and resolves every run with a graceful errored/empty result — never a hang.

test.beforeEach(async ({ page }) => {
  await stubPublisherFetches(page);
});

async function seedTwoWordlists(page) {
  await page.evaluate(() => window.__grawlixTest.addCustomWordlist({
    name: 'Alpha', scores: [90, 80, 70, 65, 55], entries: ['CHAIR', 'HAIR', 'STAR', 'TAR', 'BANANA'],
  }));
  await page.evaluate(() => window.__grawlixTest.addCustomWordlist({
    name: 'Beta', scores: [60, 50], entries: ['ARIA', 'PLUM'],
  }));
  await page.evaluate(() => window.__grawlixTest.syncWorkerConfig());
  await page.evaluate(() => window.__grawlixTest.pipelineIdle());
}

const workerNorms = (page, stack) => page.evaluate(async s => {
  const outcome = await window.__grawlixTest.runStackOnWorker(s);
  outcome.norms.sort();
  return outcome;
}, stack);

test('a single mid-flight crash respawns and re-dispatches, recovering the run', async ({ page }) => {
  await gotoApp(page);
  await seedTwoWordlists(page);

  // Reference: the same stack run cleanly, before any crash.
  const ref = await workerNorms(page, [{ tool: 'search', params: { pattern: '*A*' } }]);
  expect(ref.norms.length).toBeGreaterThan(0);

  // Crash mid-flight: the run must settle via respawn + re-dispatch, not hang.
  const outcome = await page.evaluate(async () => {
    const T = window.__grawlixTest;
    const run = T.runStackOnWorker([{ tool: 'search', params: { pattern: '*A*' } }]);
    T.forceWorkerCrashForTest();   // crash before the worker replies
    const result = await run;      // must settle via respawn, not hang
    await T.pipelineIdle();
    return { ...result, norms: result.norms.sort(), state: T.pipelineWorkerState() };
  });

  expect(outcome.aborted).toBe(false);
  expect(outcome.errored).toBe(false);
  expect(outcome.norms).toEqual(ref.norms);
  // Recovered, not latched: crashCount advanced but no unavailability.
  expect(outcome.state.crashCount).toBe(1);
  expect(outcome.state.workerUnavailable).toBe(false);
});

test('a subsequent run on the respawned worker produces the correct result', async ({ page }) => {
  await gotoApp(page);
  await seedTwoWordlists(page);

  // Reference for the post-recovery stack, captured cleanly first.
  const ref = await workerNorms(page, [{ tool: 'head_off', params: { pattern: '?' } }]);
  expect(ref.norms.length).toBeGreaterThan(0);

  // Crash mid-flight to force one respawn.
  await page.evaluate(async () => {
    const p = window.__grawlixTest.runStackOnWorker([{ tool: 'search', params: { pattern: '*A*' } }]);
    window.__grawlixTest.forceWorkerCrashForTest();
    await p;
    await window.__grawlixTest.pipelineIdle();
  });

  // A brand-new run against the respawned worker matches the clean reference.
  const got = await workerNorms(page, [{ tool: 'head_off', params: { pattern: '?' } }]);
  expect(got.aborted).toBe(false);
  expect(got.errored).toBe(false);
  expect(got.norms).toEqual(ref.norms);
  expect(await page.evaluate(() => window.__grawlixTest.pipelineWorkerState().workerUnavailable)).toBe(false);
});

test('MAX_CRASHES latches workerUnavailable and runs resolve gracefully errored', async ({ page }) => {
  await gotoApp(page);
  await seedTwoWordlists(page);

  // Below the threshold the latch stays clear.
  await page.evaluate(() => window.__grawlixTest.forceWorkerCrashForTest());
  expect(await page.evaluate(() => window.__grawlixTest.pipelineWorkerState()))
    .toMatchObject({ crashCount: 1, workerUnavailable: false });

  // The MAX_CRASHES-th crash latches unavailable — post-flip there is no main
  // corpus to run on, so it never reroutes; it settles errored.
  await page.evaluate(() => window.__grawlixTest.forceWorkerCrashForTest());
  expect(await page.evaluate(() => window.__grawlixTest.pipelineWorkerState()))
    .toMatchObject({ crashCount: 2, workerUnavailable: true });

  // A run after the latch resolves errored/empty — settles, does not hang.
  expect(await workerNorms(page, [{ tool: 'search', params: { pattern: '*A*' } }]))
    .toEqual({ aborted: false, errored: true, norms: [] });

  // The full UI render path also settles (pipelineIdle resolves) and shows an
  // empty scroller rather than freezing.
  await page.evaluate(() => window.__grawlixTest.setStack([{ tool: 'search', params: { pattern: '*A*' } }]));
  await page.evaluate(() => window.__grawlixTest.pipelineIdle());
  const rowCount = await page.evaluate(() => document.querySelectorAll('#vs-host .entry-row:not(.skeleton)').length);
  expect(rowCount).toBe(0);
});

test('giving up shows a Reload notice, refuses a new edit out loud, and Reload recovers', async ({ page }) => {
  await gotoApp(page);
  await page.evaluate(() => {
    window.__grawlixTest.forceWorkerCrashForTest();
    window.__grawlixTest.forceWorkerCrashForTest();
  });
  await expect(page.locator('.notice')).toContainText('Grawlix stopped working');

  await page.evaluate(() => { window.__grawlixTest.saveMyEdit('BRAVO', 'BRAVO', 80); });
  await expect(page.locator('#toast-container')).toContainText('Couldn’t save that edit');

  await Promise.all([page.waitForEvent('load'), page.locator('.notice .toast-action').click()]);
  await page.evaluate(() => window.__grawlixTest.whenReady());
  expect(await page.evaluate(() => window.__grawlixTest.pipelineWorkerState().workerUnavailable)).toBe(false);
  await expect(page.locator('.notice')).toHaveCount(0);
});

test('two crashes far apart do not give up on the worker', async ({ page }) => {
  await gotoApp(page);
  await seedTwoWordlists(page);
  await page.evaluate(() => {
    window.__grawlixTest.forceWorkerCrashForTest();
    const now = Date.now;
    Date.now = () => now() + 60 * 60 * 1000;
    window.__grawlixTest.forceWorkerCrashForTest();
  });
  const got = await workerNorms(page, [{ tool: 'search', params: { pattern: 'CHAIR' } }]);
  expect(got).toEqual({ aborted: false, errored: false, norms: ['chair'] });
});

test('a crash settles a waiting request at once', async ({ page }) => {
  await gotoApp(page);
  const reply = await page.evaluate(() => {
    const T = window.__grawlixTest;
    // The worker drops a window that names no run it holds, so only the crash can answer.
    const waiting = T.fetchWorkerRows(0, 10, -999, 1e8);
    T.forceWorkerCrashForTest();
    return waiting;
  });
  expect(reply).toBeNull();
});
