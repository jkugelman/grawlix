import { test, expect } from '@playwright/test';
import { stubPublisherFetches, gotoApp } from './helpers.js';

const LONG = 'the quick brown fox jumps over the lazy dog';

const peek = page => page.locator('.entry-peek');
const cell = (page, i) => page.locator(`.entry-row[data-idx="${i}"] .atom-entry`).first();

test.beforeEach(async ({ page }) => {
  await stubPublisherFetches(page);
  await gotoApp(page);
  await page.evaluate(e => window.__grawlixTest.addCustomWordlist({ name: 'Src', entries: e, scores: e.map(() => 50) }), ['apple', LONG]);
  await page.evaluate(() => window.__grawlixTest.setStack([{ tool: 'search', params: { pattern: '*e*' } }]));
  await page.evaluate(() => window.__grawlixTest.pipelineIdle());
});

test('hovering a cut-off entry shows all of it in place, highlights included', async ({ page }) => {
  await expect(cell(page, 1)).toContainText('the quick');
  await cell(page, 1).hover();
  await expect(peek(page)).toBeVisible();
  await expect(peek(page)).toHaveText(LONG);
  expect(await peek(page).locator('mark').count()).toBe(await cell(page, 1).locator('mark').count());

  const textStart = loc => loc.evaluate(el => {
    const r = document.createRange();
    r.selectNodeContents(el);
    const { left, top } = r.getBoundingClientRect();
    return [left, top].map(Math.round);
  });
  const [a, b] = [await textStart(cell(page, 1)), await textStart(peek(page))];
  expect(Math.abs(a[0] - b[0])).toBeLessThanOrEqual(1);
  expect(Math.abs(a[1] - b[1])).toBeLessThanOrEqual(1);

  await cell(page, 0).hover();
  await expect(peek(page)).toBeHidden();
});

test('the row under the peek keeps its click, which puts the peek away', async ({ page }) => {
  await cell(page, 1).hover();
  await expect(peek(page)).toBeVisible();
  await page.mouse.down();
  await expect(peek(page)).toBeHidden();
  await page.mouse.up();
  await expect(page.locator('#entry-panel')).toBeVisible();
  await expect(page.locator('.entry-row[data-idx="1"]')).toHaveClass(/selected/);
});

test('a repaint that moves the entry away takes the peek with it', async ({ page }) => {
  await cell(page, 1).hover();
  await expect(peek(page)).toBeVisible();
  await page.evaluate(() => window.__grawlixTest.setStack([{ tool: 'search', params: { pattern: 'apple' } }]));
  await expect(peek(page)).toBeHidden();
});

test('a grouped row\'s cut-off entry can be seen whole', async ({ page }) => {
  const second = 'now zqx jumbled up words here with quite a few more of them';
  await page.setViewportSize({ width: 1600, height: 620 });
  await page.evaluate(async entries => {
    const T = window.__grawlixTest;
    await T.addCustomWordlist({ name: 'Groups', entries, scores: entries.map(() => 50) });
    await T.setStack([{ tool: 'search', params: { pattern: '*zqx*' } }, { tool: 'anagrams', params: { pattern: '' }, grouped: true }]);
    await T.pipelineIdle();
  }, ['here now zqx jumbled up words with quite a few more of them', second]);
  const member = page.locator('.group-chains .atom-entry').filter({ hasText: second });
  await expect(member).toBeVisible();

  // Sized from the drawn text: fonts differ between machines.
  const { x, width } = await member.boundingBox();
  await page.setViewportSize({ width: Math.round(x + width / 2), height: 620 });
  const cut = () => member.evaluate(el => el.getBoundingClientRect().right > el.closest('.group-chains').getBoundingClientRect().right);
  await expect.poll(cut).toBe(true);
  await member.hover({ position: { x: 6, y: 8 } });
  await expect(peek(page)).toHaveText(second);
  await expect(peek(page).locator('mark')).toHaveText('zqx');
});
