// Rebus tool — repeatable string→symbol pairs emitting synthetic entries, the
// symbol suggestions popup, and the string box's Search cheat sheet. See
// docs/tools.md and docs/design.md § URL state (repeatable params).

import { test, expect } from '@playwright/test';
import { stubPublisherFetches, gotoApp, addTool, expectVisible } from './helpers.js';

test.beforeEach(async ({ page }) => {
  await stubPublisherFetches(page);
});

async function addRebusFixture(page) {
  await page.evaluate(() => window.__grawlixTest.addCustomWordlist({
    name: 'RebusTest',
    entries: ['barstool', 'costar', 'cat', 'dog'],
    scores: [70, 60, 40, 40],
  }));
}

const rebusRow = page => page.locator('.tool-row', { has: page.locator('.rebus-pairs') });

test('adding Rebus from the index shows one empty pair', async ({ page }) => {
  await gotoApp(page);
  await addRebusFixture(page);
  await addTool(page, 'rebus');
  const row = rebusRow(page);
  await expect(row.locator('.rebus-pair')).toHaveCount(1);
  await expect(row.locator('input[data-key="string"]')).toHaveValue('');
  await expect(row.locator('input[data-key="symbol"]')).toHaveValue('');
});

test('typing a pair produces a synthetic entry absent from the corpus', async ({ page }) => {
  await gotoApp(page);
  await addRebusFixture(page);
  await addTool(page, 'rebus');
  const row = rebusRow(page);
  await row.locator('input[data-key="string"]').fill('tool');
  await row.locator('input[data-key="symbol"]').fill('Ⓣ');
  await expectVisible(page, ['barsⓉ']);
});

test('add/remove pairs — + rides the last pair, × every pair once there are two', async ({ page }) => {
  await gotoApp(page);
  await addRebusFixture(page);
  await addTool(page, 'rebus');
  const row = rebusRow(page);
  const pairs = row.locator('.rebus-pair');
  await expect(row.locator('.rebus-pair-remove')).toHaveCount(0);
  await expect(pairs.first().locator('.rebus-pair-add')).toHaveCount(1);
  await row.locator('.rebus-pair-add').click();
  await expect(pairs).toHaveCount(2);
  await expect(row.locator('.rebus-pair-remove')).toHaveCount(2);
  await expect(row.locator('.rebus-pair-add')).toHaveCount(1);
  await expect(pairs.last().locator('.rebus-pair-add')).toHaveCount(1);
  await pairs.last().locator('.rebus-pair-remove').click();
  await expect(pairs).toHaveCount(1);
  await expect(row.locator('.rebus-pair-remove')).toHaveCount(0);
  await expect(pairs.first().locator('.rebus-pair-add')).toHaveCount(1);
});

test('adding a second Rebus adds a pair to the first', async ({ page }) => {
  await gotoApp(page);
  await addRebusFixture(page);
  await addTool(page, 'rebus');
  const strings = rebusRow(page).locator('input[data-key="string"]');
  const symbols = rebusRow(page).locator('input[data-key="symbol"]');
  await strings.fill('tool');
  await symbols.fill('Ⓣ');
  await addTool(page, 'rebus');
  await expect(rebusRow(page)).toHaveCount(1);
  await expect(strings).toHaveCount(2);
  await expect(strings.last()).toBeFocused();
  await strings.last().fill('star');
  await symbols.last().fill('★');
  await expectVisible(page, ['barsⓉ', 'co★']);
});

test('the toast moves the new pair, with what was typed, to a separate Rebus', async ({ page }) => {
  await gotoApp(page);
  await addRebusFixture(page);
  await addTool(page, 'rebus');
  const rows = rebusRow(page);
  await rows.locator('input[data-key="string"]').fill('tool');
  await rows.locator('input[data-key="symbol"]').fill('Ⓣ');
  await addTool(page, 'rebus');
  await rows.locator('input[data-key="string"]').last().fill('bar');
  await rows.locator('input[data-key="symbol"]').last().fill('Ⓑ');
  await page.getByRole('button', { name: 'Use a separate Rebus' }).click();
  await expect(rows).toHaveCount(2);
  await expect(page.locator('.rebus-pair')).toHaveCount(2);
  await expect(rows.last().locator('input[data-key="string"]')).toBeFocused();
  await expect(rows.last().locator('input[data-key="string"]')).toHaveValue('bar');
  await expectVisible(page, ['ⒷsⓉ']);
});

test('on a phone, every pair lines up', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 760 });
  await gotoApp(page);
  await addTool(page, 'rebus');
  const row = rebusRow(page);
  await row.locator('.rebus-pair-add').click();
  for (const part of ['input[data-key="string"]', 'input[data-key="symbol"]', '.rebus-pair-remove']) {
    const [first, last] = await row.locator(part).evaluateAll(els => els.map(e => {
      const { left, width } = e.getBoundingClientRect();
      return { left, width };
    }));
    expect(last, part).toEqual(first);
  }
});

test('removing the first pair keeps the second', async ({ page }) => {
  await gotoApp(page);
  await addRebusFixture(page);
  await addTool(page, 'rebus');
  const row = rebusRow(page);
  const pairs = row.locator('.rebus-pair');
  await pairs.first().locator('input[data-key="string"]').fill('tool');
  await pairs.first().locator('input[data-key="symbol"]').fill('Ⓣ');
  await row.locator('.rebus-pair-add').click();
  await pairs.last().locator('input[data-key="string"]').fill('star');
  await pairs.last().locator('input[data-key="symbol"]').fill('★');
  await expectVisible(page, ['barsⓉ', 'co★']);
  await pairs.first().locator('.rebus-pair-remove').click();
  await expect(pairs).toHaveCount(1);
  await expect(pairs.first().locator('input[data-key="string"]')).toHaveValue('star');
  await expect(pairs.first().locator('input[data-key="symbol"]')).toHaveValue('★');
  await expectVisible(page, ['co★']);
});

test('the string box offers no cheat sheet — the find is a literal', async ({ page }) => {
  await gotoApp(page);
  await addRebusFixture(page);
  await addTool(page, 'rebus');
  await rebusRow(page).locator('input[data-key="string"]').focus();
  await expect(page.locator('.popup-help.open')).toHaveCount(0);
});

test('focusing the symbol box opens the suggestions popup; clicking inserts', async ({ page }) => {
  await gotoApp(page);
  await addRebusFixture(page);
  await addTool(page, 'rebus');
  const symbol = rebusRow(page).locator('input[data-key="symbol"]');
  await symbol.focus();
  await expect(page.locator('.symbol-suggest.open')).toBeVisible();
  await page.locator('.symbol-suggest .symbol-cell[data-symbol="Ⓣ"]').click();
  await expect(symbol).toHaveValue('Ⓣ');
});

test('two pairs round-trip through the URL and apply simultaneously', async ({ page }) => {
  await gotoApp(page);
  await addRebusFixture(page);
  await page.evaluate(() => {
    history.replaceState(null, '', '?rebus=tool&symbol=Ⓣ&string=star&symbol=★');
    Router.applyURL();
    renderMergedDetail();
  });

  const params = await page.evaluate(() => ToolStack.getUserStack()[0].params);
  expect(params.string).toEqual(['tool', 'star']);
  expect(params.symbol).toEqual(['Ⓣ', '★']);

  await expectVisible(page, ['barsⓉ', 'co★']);

  const search = await page.evaluate(() => { Router.navigate(); return location.search; });
  expect(search).toBe('?rebus=tool&symbol=' + encodeURIComponent('Ⓣ') + '&string=star&symbol=' + encodeURIComponent('★'));
});
