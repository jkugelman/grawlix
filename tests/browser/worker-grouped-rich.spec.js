import { test, expect } from '@playwright/test';
import { stubPublisherFetches, gotoApp, expectGroups } from './helpers.js';

// Chunk oracle: GROUPED and TRANSFORM-CHAIN results ship their corpus atoms RICH
// (self-contained: norm/display/score/rawScore/comment/sourceId) — mirroring what
// the flat tier already does (worker-rich-windowed). The decoded rows must render
// the right entries, scores, anchors, and group chains. Synthetic { s } atoms — a
// tool output present in no wordlist — decode the same way; the transform stacks
// below emit some.

test.beforeEach(async ({ page }) => {
  await stubPublisherFetches(page);
});

// One primary list carries the grouping fodder; an overlapping secondary list
// makes the merge resolve a priority winner per entry, so the merged-scope Source
// column is non-trivial and the rich atom's sourceId must reconstruct the winner.
//
// Fixture constraints (executor.js bucketize): a group needs >= 2 members, and
// an anchored tool (Dead center) drops a group whose key isn't itself an entry.
// Head off/Back off only emit an output that's itself a corpus entry, so the chains
// stay corpus-atom (rich) — synthetic { s } atoms aren't reachable from these
// transforms and aren't this chunk's subject (they're untouched here and already
// covered round-tripping by worker-rich-tiers.spec.js).
//   - Anagram groups (string key): elvis/lives/evils/veils (4), stressed/desserts (2).
//   - Head off→Back off chain: scare → care → car (each a corpus entry, 3 atoms).
//   - Dead-center group (anchored + highlighted members): abe centers babel/label.
const PRIMARY = [
  ['elvis', 70, 'king'],
  ['lives', 65, ''],
  ['evils', 30, 'plural'],
  ['veils', 25, ''],
  ['stressed', 80, ''],
  ['desserts', 75, 'sweet'],
  ['scare', 50, ''],
  ['care', 40, 'tend'],   // head_off('scare',1) → 'care'
  ['car', 35, ''],        // back_off('care',1) → 'car'
  ['abe', 45, ''],        // dead-center anchor for babel/label below
  ['babel', 40, ''],      // b·abe·l
  ['label', 38, ''],      // l·abe·l
];

// Overlapping list, seeded FIRST below so it's the earlier (higher-priority)
// source — the merge winner for every shared norm is Beta, and the rich atom's
// sourceId must reconstruct it (not Alpha) for the Source column to match.
const SECONDARY = PRIMARY.map(([e, s]) => [e, s + 100, 'hi']);

function unzip(rows) {
  return {
    entries: rows.map(r => r[0]),
    scores: rows.map(r => r[1]),
    comments: rows.map(r => r[2]),
  };
}

async function seedCorpus(page) {
  await page.evaluate(({ primary, secondary }) => {
    window.__grawlixTest.addCustomWordlist({ name: 'Beta', ...secondary });
    return window.__grawlixTest.addCustomWordlist({ name: 'Alpha', ...primary });
  }, {
    primary: unzip(PRIMARY),
    secondary: unzip(SECONDARY),
  });
}

async function setStack(page, stack) {
  await page.evaluate(s => window.__grawlixTest.setStack(s), stack);
  await page.evaluate(() => window.__grawlixTest.pipelineIdle());
}

async function settle(page) {
  await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
}

// Capture every rendered row (both flat-style .entry-row chains and grouped
// .group-row) by structural HTML so the compare is byte-exact, sorted by their
// pixel top so DOM order can't perturb it.
function captureRows(page) {
  return page.evaluate(() => {
    const rows = [...document.querySelectorAll('#vs-host .entry-row:not(.skeleton), #vs-host .group-row')];
    return rows.map(r => ({
      top: r.style.top,
      text: (r.textContent || '').trim(),
      marks: [...r.querySelectorAll('mark')].map(m => m.textContent),
      html: r.innerHTML,
    })).sort((a, b) => parseFloat(a.top) - parseFloat(b.top));
  });
}

// The rich-atom decode is the only path, so a non-empty well-formed render IS the
// proof it decoded — there's no { i }-index fallback left to silently mask it.
async function renderRich(page, stack, syncScope) {
  await page.evaluate(s => window.__grawlixTest.syncWorkerConfig(s), syncScope);
  await setStack(page, []);            // clear so the next setStack is a real fresh run
  await setStack(page, stack);
  await page.evaluate(() => window.scrollTo(0, 0));
  await settle(page);
  const rows = await captureRows(page);
  expect(rows.length).toBeGreaterThan(0);
  return rows;
}

// ─── Transform-chain tier ─────────────────────────────────────────────────────

test('transform chain (Head off then Back off) ships rich atoms that decode the chain', async ({ page }) => {
  await gotoApp(page);
  await seedCorpus(page);
  // Merged scope (gotoApp default) renders the Source column, so the rich atom's
  // sourceId reconstruction is exercised.
  await renderRich(page, [
    { tool: 'head_off', params: { pattern: '?' } },
    { tool: 'back_off', params: { pattern: '?' } },
  ], undefined);

  const rows = await page.evaluate(() => window.__grawlixTest.getVisibleEntries());
  const chain = rows.find(r => Array.isArray(r) && r.includes('car'));
  expect(chain).toEqual(['scare', 'care', 'car']);
});

test('single transform (Head off) with input highlights ships rich atoms', async ({ page }) => {
  await gotoApp(page);
  await seedCorpus(page);
  await renderRich(page, [{ tool: 'head_off', params: { pattern: '?' } }], undefined);

  const rows = await page.evaluate(() => window.__grawlixTest.getVisibleEntries());
  expect(rows.some(r => Array.isArray(r) && r[0] === 'scare' && r[1] === 'care')).toBe(true);
});

// ─── Grouped tier ─────────────────────────────────────────────────────────────

test('grouped anagrams (string key) ship rich atoms that decode the group', async ({ page }) => {
  await gotoApp(page);
  await seedCorpus(page);
  await renderRich(page, [{ tool: 'anagrams', grouped: true }], undefined);

  const groups = await page.evaluate(() => window.__grawlixTest.getVisibleGroups());
  const members = groups.flatMap(g => g.chains.flat());
  for (const word of ['elvis', 'lives', 'evils', 'veils']) expect(members).toContain(word);
  for (const g of groups) expect(g.count).toBeGreaterThanOrEqual(2);
});

// A single-key grouped result retains its members as corpus indices (materialized per
// window), not the eager member object graph. Regression guard for the tryPackGroupJoin
// gate — break it and the set silently reverts to eager (or, worse, packs a multi-key
// result and mis-dedups its stats).
test('a single-key grouped result is index-packed, not the eager member graph', async ({ page }) => {
  await gotoApp(page);
  await seedCorpus(page);
  await renderRich(page, [{ tool: 'anagrams', grouped: true }], undefined);

  const info = await page.evaluate(() => window.__grawlixTest.retainedResultInfo());
  expect(info.packed).toBe(true);
  expect(info.laneKind).toBe('set');
  expect(info.atoms).toBeGreaterThan(0);              // members retained as indices
  expect(info.bytes / info.atoms).toBeLessThan(20);   // packed band; the eager member was ~170 B
});

// A packed member is re-materialized with only the group tool's own marks, so a
// highlighting filter above the group must keep the result eager or its marks vanish.
test('a highlighting filter above a group keeps its marks on the members', async ({ page }) => {
  await gotoApp(page);
  await seedCorpus(page);
  const rows = await renderRich(page, [{ tool: 'search', params: { pattern: '*v*' } }, { tool: 'anagrams', grouped: true }], undefined);

  const elvis = rows.find(r => r.text.includes('elvis'));
  expect(elvis.marks.filter(m => m === 'v').length).toBe(4);
});

test('grouped dead center (anchored, highlighted members) ships rich atoms with center marks', async ({ page }) => {
  await gotoApp(page);
  await seedCorpus(page);
  await renderRich(page, [{ tool: 'dead_center', grouped: true }], undefined);

  const groups = await page.evaluate(() => window.__grawlixTest.getVisibleGroups());
  const abe = groups.find(g => g.anchor?.entry === 'abe');
  expect(abe).toBeTruthy();
  const members = abe.chains.flat();
  for (const word of ['babel', 'label']) expect(members).toContain(word);

  const rows = await captureRows(page);
  const abeRow = rows.find(r => r.text.includes('babel'));
  expect(abeRow.marks).toContain('abe');
});

// Pins the reproject path (runId unchanged): a re-run re-picks the anchor and would pass
// even with the stale-anchor bug.
test('a rescore that demotes the anchor re-picks it without dropping the group', async ({ page }) => {
  await gotoApp(page);
  await page.evaluate(() => window.__grawlixTest.addCustomWordlist({
    name: 'Spellings',
    entries: ['ADA', 'Ada', 'madam', 'radar'],
    scores: [50, 50, 50, 50],
  }));
  await page.evaluate(() => window.__grawlixTest.pipelineIdle());
  await page.evaluate(() => window.__grawlixTest.setStack([{ tool: 'dead_center', grouped: true }]));
  await page.evaluate(() => {
    const input = document.querySelector('#score-range-input');
    input.value = '50+';
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await expectGroups(page, gs => gs.map(g => g.anchor), [{ entry: 'ADA', score: 50 }]);
  const runId = await page.evaluate(() => window.__grawlixTest.lastCompletedRunId());

  await page.evaluate(() => window.__grawlixTest.rescoreFrom({ norm: 'ada', display: 'ADA' }, 40));

  await expectGroups(page, gs => gs.map(g => g.anchor), [{ entry: 'Ada', score: 50 }]);
  expect(await page.evaluate(() => window.__grawlixTest.lastCompletedRunId())).toBe(runId);
});

// ─── Scoped (single-source) view ──────────────────────────────────────────────
// The rich encoding is scope-gated (useOwned requires ownedScope === scope), so
// prove a scoped grouped run too. Scope FIRST, then sync, so the worker builds
// ownedCorpus for Alpha and sets ownedScope = Alpha's dbKey.

test('scoped grouped anagrams ship rich atoms that decode the group', async ({ page }) => {
  await gotoApp(page);
  await seedCorpus(page);
  await page.evaluate(() => window.__grawlixTest.setScope('Alpha'));
  await page.evaluate(() => window.__grawlixTest.pipelineIdle());
  await renderRich(page, [{ tool: 'anagrams', grouped: true }], undefined);

  const groups = await page.evaluate(() => window.__grawlixTest.getVisibleGroups());
  const members = groups.flatMap(g => g.chains.flat());
  for (const word of ['elvis', 'lives', 'evils', 'veils']) expect(members).toContain(word);
});
