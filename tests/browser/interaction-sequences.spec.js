import { test, expect } from '@playwright/test';
import { stubPublisherFetches, gotoApp, readVisible, addTool } from './helpers.js';

// The sibling of human-typing.spec.js: interactions that span several runs, or land in
// the middle of one, rather than a single settled run. Each test here covers a sequence
// the suite asserted only the endpoints of -- the stack's ORDER but not its rows, a
// settled view op but not one arriving mid-stream, a mid-stream fetch at the protocol
// level but never through the scroller a user actually scrolls.
//
// The forced 1ms yield is load-bearing in the two streaming tests: at the shipped 30ms
// budget this corpus finishes in one batch, so the interaction would land after the run
// instead of during it and the test would quietly assert nothing. Both then hold the run
// open at HOLD_AT rows until they've acted, since a busy machine can finish it first.

const FILLER = 12000;
const HOLD_AT = 600;
const AFFIX = ['BAK', 'BAKE', 'BAKED'];

test.beforeEach(async ({ page }) => {
  await stubPublisherFetches(page);
});

async function seed(page) {
  await page.evaluate(async ({ affix, filler }) => {
    const entries = [...affix], scores = affix.map(() => 50);
    for (let i = 0; i < filler; i++) { entries.push('W' + String(i).padStart(5, '0')); scores.push(10 + (i % 60)); }
    await window.__grawlixTest.addCustomWordlist({ name: 'Big', entries, scores });
    await window.__grawlixTest.syncWorkerConfig();
  }, { affix: AFFIX, filler: FILLER });
}

const settle = page => page.evaluate(() => window.__grawlixTest.pipelineIdle());

test('a stack built one tool at a time lands where the same stack applied at once does', async ({ page }) => {
  await gotoApp(page);
  await seed(page);

  await page.evaluate(() => window.__grawlixTest.setStack([
    { tool: 'back_off', params: { pattern: 'ed' } },
    { tool: 'search', params: { pattern: 'bak' } },
  ]));
  await settle(page);
  const atOnce = await readVisible(page);
  expect(atOnce.length).toBeGreaterThan(0);

  await page.evaluate(() => window.__grawlixTest.setStack([]));
  await settle(page);

  const params = page.locator('.tool-row input[data-key="pattern"]');
  await addTool(page, 'back_off');
  await params.nth(0).fill('ed');
  await settle(page);
  await addTool(page, 'search');
  await params.nth(1).fill('bak');

  await expect.poll(() => readVisible(page)).toEqual(atOnce);
});

test('a sort change landing mid-stream reprojects the run instead of restarting it', async ({ page }) => {
  await gotoApp(page);
  await seed(page);

  const out = await page.evaluate(async HOLD_AT => {
    const T = window.__grawlixTest;
    T.setWorkerYieldIntervalForTest(1);
    T.holdRunAtTotalForTest(HOLD_AT);
    const cap = T.captureWorkerPartialsForTest();
    const started = T.setStack([{ tool: 'search', params: { pattern: 'W*' } }]);

    let streamRunId = null;
    while (streamRunId == null) {
      const held = cap.peek().find(p => p.total >= HOLD_AT);
      if (held) streamRunId = held.runId; else await new Promise(r => setTimeout(r, 1));
    }
    const streamingAtChange = !!document.querySelector('#entries-table-panel.pipeline-streaming');
    T.applySort('score', 'desc');
    T.releaseRunForTest();

    await started;
    await T.pipelineIdle();
    const partialRunIds = [...new Set(cap.stop().map(p => p.runId))];
    T.setWorkerYieldIntervalForTest(30);
    const finalRunId = T.lastCompletedRunId();
    const reply = await T.fetchWorkerRows(0, 12, finalRunId);
    return { streamRunId, finalRunId, streamingAtChange, partialRunIds, top: reply.rows.map(r => r.score) };
  }, HOLD_AT);

  expect(out.streamRunId).not.toBeNull();
  expect(out.streamingAtChange).toBe(true);
  expect(out.partialRunIds).toEqual([out.streamRunId]);
  expect(out.finalRunId).toBe(out.streamRunId);
  expect(out.top).toEqual([...out.top].sort((a, b) => b - a));
});

test('scrolling mid-stream paints real rows, and the run still settles correctly', async ({ page }) => {
  await gotoApp(page);
  await seed(page);

  const out = await page.evaluate(async HOLD_AT => {
    const T = window.__grawlixTest;
    // Read the DOM directly: getVisibleEntries awaits pipelineIdle, so mid-stream it
    // blocks until the run settles and hands back the SETTLED view -- this test would
    // pass while never once looking at the screen during a stream.
    const rowsNow = () => [...document.querySelectorAll('#vs-host .entry-row')]
      .map(r => (r.querySelector('.atom-entry')?.textContent ?? '').trim())
      .filter(Boolean);

    T.setWorkerYieldIntervalForTest(1);
    T.holdRunAtTotalForTest(HOLD_AT);
    const run = (async () => {
      await T.setStack([{ tool: 'search', params: { pattern: 'W*' } }]);
      await T.pipelineIdle();
    })();

    let mid = null, countAtScroll = 0;
    while (!mid) {
      const count = T.scrollerRowCount();
      if (count >= HOLD_AT) {
        countAtScroll = count;
        window.scrollTo(0, 300 * 24);
        await T.windowIdle();
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
        const rows = rowsNow();
        if (rows.length) mid = rows;
      }
      if (!mid) await new Promise(r => setTimeout(r, 0));
    }

    T.releaseRunForTest();
    await run;
    T.setWorkerYieldIntervalForTest(30);
    return { mid, countAtScroll, settled: T.scrollerRowCount() };
  }, HOLD_AT);

  expect(out.mid).not.toBeNull();
  expect(out.countAtScroll).toBeLessThan(FILLER);
  expect(out.mid.length).toBeGreaterThan(0);
  for (const row of out.mid) expect(row).toMatch(/^w\d{5}$/i);
  expect(new Set(out.mid).size).toBe(out.mid.length);
  expect(out.settled).toBe(FILLER);
});

test('a wordlist rebuild landing mid-run restarts the run once the lists are ready', async ({ page }) => {
  await gotoApp(page);
  await seed(page);

  const interrupted = await page.evaluate(async HOLD_AT => {
    const T = window.__grawlixTest;
    T.setWorkerYieldIntervalForTest(1);
    T.holdRunAtTotalForTest(HOLD_AT);
    const run = T.setStack([{ tool: 'search', params: { pattern: 'W*' } }]);
    while (T.scrollerRowCount() < HOLD_AT) await new Promise(r => setTimeout(r, 1));
    const synced = T.syncWorkerConfig();
    T.releaseRunForTest();
    await Promise.all([run, synced]);
    await T.pipelineIdle();
    return T.scrollerRowCount();
  }, HOLD_AT);

  const undisturbed = await page.evaluate(async () => {
    const T = window.__grawlixTest;
    await T.setStack([{ tool: 'search', params: { pattern: 'W*' } }]);
    await T.pipelineIdle();
    return T.scrollerRowCount();
  });
  expect(undisturbed).toBeGreaterThan(HOLD_AT);
  expect(interrupted).toBe(undisturbed);
});

// ─── Selecting mid-stream ────────────────────────────

const holdRun = page => page.evaluate(HOLD_AT => {
  const T = window.__grawlixTest;
  T.setWorkerYieldIntervalForTest(1);
  T.holdRunAtTotalForTest(HOLD_AT);
  window.__cap = T.captureWorkerPartialsForTest();
}, HOLD_AT);
const heldRun = (page, total = HOLD_AT) => page.waitForFunction(n => window.__cap.peek().some(p => p.total >= n), total);
const letGo = page => page.evaluate(async () => {
  const T = window.__grawlixTest;
  T.releaseRunForTest();
  await T.pipelineIdle();
  window.__cap.stop();
  T.setWorkerYieldIntervalForTest(30);
});
const selected = page => page.locator('.entry-row.selected .atom-entry').allTextContents();

test('a row selected during a newly opened wordlist\'s first run stays selected', async ({ page }) => {
  await gotoApp(page);
  await seed(page);
  await page.evaluate(() => window.__grawlixTest.setStack([{ tool: 'search', params: { pattern: 'W*' } }]));
  await settle(page);

  await holdRun(page);
  await page.evaluate(() => { window.__grawlixTest.setScope('Big'); });
  await heldRun(page);
  await page.locator('.entry-row[data-idx="3"] .atom-len').click();
  await expect(page.locator('#entries-table-panel')).toHaveClass(/pipeline-streaming/);
  const picked = await selected(page);
  expect(picked).toHaveLength(1);

  await letGo(page);
  await expect(page.locator('#entries-table-panel')).not.toHaveClass(/pipeline-streaming/);
  expect(await selected(page)).toEqual(picked);
});

test('the cursor stays with its row as better rows stream in above it', async ({ page }) => {
  await gotoApp(page);
  await page.evaluate(async filler => {
    const entries = Array.from({ length: filler }, (_, i) => 'W' + String(i).padStart(5, '0'));
    const scores = entries.map((_, i) => (i >= 11000 && i < 11005 ? 60 : i < 10 ? 50 : 20));
    await window.__grawlixTest.addCustomWordlist({ name: 'Big', entries, scores });
    await window.__grawlixTest.syncWorkerConfig();
    window.__grawlixTest.applySort('score', 'desc');
  }, FILLER);
  await settle(page);

  await holdRun(page);
  await page.evaluate(() => { window.__grawlixTest.setStack([{ tool: 'search', params: { pattern: 'W*' } }]); });
  await heldRun(page);
  await page.locator('.entry-row[data-idx="3"] .atom-len').click();
  const picked = await selected(page);
  expect(picked).toEqual(['w00003']);
  const expectMoved = async () => {
    await expect(page.locator('.entry-row.cursor')).toHaveAttribute('data-idx', '8');
    await expect(page.locator('.entry-row.cursor .atom-entry')).toHaveText(picked);
    expect(await selected(page)).toEqual(picked);
  };

  await page.evaluate(() => {
    window.__grawlixTest.releaseRunForTest();
    window.__grawlixTest.holdRunAtTotalForTest(11500);
  });
  await heldRun(page, 11500);
  await expect(page.locator('#entries-table-panel')).toHaveClass(/pipeline-streaming/);
  await expectMoved();

  await letGo(page);
  await expectMoved();
});
