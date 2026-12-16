import { test, expect } from '@playwright/test';
import { TOOLS, DEFAULT_FAVORITES } from '../../site/src/engine/tools.js';
import { stubPublisherFetches, gotoApp, addTool } from './helpers.js';

const tip       = page => page.locator('.tool-tip');
const rowLabel  = page => page.locator('#tool-stack .tool-row > .tool-label');
const barLabel  = page => page.locator('#tool-stack .search-bar > .tool-label');
const favorites = page => page.locator('#tool-bar .tool-bar-favorite');

const exampleRows = tool => tool.examples.flatMap(e => e.out).length;

test.beforeEach(async ({ page }) => {
  await stubPublisherFetches(page);
  await gotoApp(page);
});

async function expectTipFor(page, tool) {
  await expect(tip(page)).toBeVisible();
  await expect(tip(page)).toContainText(tool.desc);
  if (tool.details) await expect(tip(page)).toContainText(tool.details.replace(/<[^>]+>/g, ''));
  await expect(tip(page).locator('.tool-examples li:visible')).toHaveCount(exampleRows(tool));
}

test('hovering a tool row\'s name explains the tool, and leaving puts it away', async ({ page }) => {
  await addTool(page, 'kangaroos');
  await rowLabel(page).hover();
  await expectTipFor(page, TOOLS.kangaroos);
  await expect(rowLabel(page)).toHaveAttribute('aria-describedby', 'tool-tip-desc');
  await page.locator('#tool-stack .tool-row input[type="text"]').hover();
  await expect(tip(page)).toBeHidden();
  await barLabel(page).hover();
  await expectTipFor(page, TOOLS.search);
  await expect(tip(page).locator('code')).toHaveText(['?', '*', '#', '@']);
  await expect(tip(page).getByRole('img', { name: 'Replace' })).toBeVisible();
});

test('the tip follows the mouse along the favorites, and a click adds the tool and puts it away', async ({ page }) => {
  await favorites(page).nth(0).hover();
  await expectTipFor(page, TOOLS[DEFAULT_FAVORITES[0]]);
  await favorites(page).nth(1).hover();
  await expectTipFor(page, TOOLS[DEFAULT_FAVORITES[1]]);
  await favorites(page).nth(1).click();
  await expect(tip(page)).toBeHidden();
  await expect(rowLabel(page)).toHaveCount(1);
});

const button = (page, name) => tip(page).getByRole('button', { name });

test('the card stays while the mouse is on it, and Remove takes out its own row', async ({ page }) => {
  await addTool(page, 'kangaroos');
  await addTool(page, 'joeys');
  await rowLabel(page).nth(1).hover();
  await expect(button(page, 'Remove Joeys')).toHaveText(/^Remove\s+Joeys$/, { useInnerText: true });
  await button(page, 'Remove').hover();
  await page.waitForTimeout(500);   // past the hide delay
  await expectTipFor(page, TOOLS.joeys);
  await button(page, 'Remove').click();
  await expect(rowLabel(page)).toHaveText([/Kangaroos/]);
  await expect(tip(page)).toBeHidden();
});

test('a row\'s star puts its tool on the bar and takes it off, with the card still up', async ({ page }) => {
  await addTool(page, 'kangaroos');
  const onBar = page.locator('.tool-bar-favorite[data-tool="kangaroos"]');
  await rowLabel(page).hover();
  await button(page, 'Favorite').click();
  await expect(onBar).toHaveCount(1);
  await expect(button(page, 'Favorite')).toHaveAttribute('aria-pressed', 'true');
  await button(page, 'Favorite').click();
  await expect(onBar).toHaveCount(0);
  await expect(button(page, 'Favorite')).toHaveAttribute('aria-pressed', 'false');
});

test('a favorite\'s card adds the tool, and its star takes the favorite off the bar', async ({ page }) => {
  await favorites(page).first().hover();
  await button(page, 'Add').click();
  await expect(tip(page)).toBeHidden();
  await expect(rowLabel(page)).toHaveText([new RegExp(TOOLS[DEFAULT_FAVORITES[0]].name)]);
  await favorites(page).nth(1).hover();
  await button(page, 'Favorite').click();
  await expect(page.locator(`.tool-bar-favorite[data-tool="${DEFAULT_FAVORITES[1]}"]`)).toHaveCount(0);
  await expect(tip(page)).toBeHidden();
});

test('the Search bar\'s card offers only the star', async ({ page }) => {
  await barLabel(page).hover();
  await expect(tip(page).getByRole('button')).toHaveText([/Favorite/]);
});

test('in a short window the examples scroll and the buttons stay on screen', async ({ page }) => {
  await page.setViewportSize({ width: 1000, height: 420 });
  await addTool(page, 'twins');
  await rowLabel(page).hover();
  await expect(button(page, 'Remove')).toBeInViewport({ ratio: 1 });
  const list = tip(page).locator('.tool-examples');
  expect(await list.evaluate(el => el.scrollHeight > el.clientHeight)).toBe(true);
});

test('tabbing to a favorite shows its tip, and Escape puts it away', async ({ page, browserName }) => {
  test.skip(browserName === 'webkit', 'WebKit on macOS skips buttons when tabbing, by system setting');
  await page.locator('.tool-bar-open').focus();
  await page.keyboard.press('Tab');
  await expect(favorites(page).first()).toBeFocused();
  await expectTipFor(page, TOOLS[DEFAULT_FAVORITES[0]]);
  await page.keyboard.press('Escape');
  await expect(tip(page)).toBeHidden();
});

test('changing the stack puts away a tip whose row is gone', async ({ page }) => {
  await addTool(page, 'kangaroos');
  await rowLabel(page).hover();
  await expect(tip(page)).toBeVisible();
  await page.evaluate(() => document.querySelector('#tool-stack .tool-row-remove').click());
  await expect(rowLabel(page)).toHaveCount(0);
  await expect(tip(page)).toBeHidden();
});

test.describe('on a touch phone', () => {
  test.use({ viewport: { width: 390, height: 700 }, hasTouch: true });

  test('tapping a tool\'s name opens its tip on screen, and another tap closes it', async ({ page }) => {
    await addTool(page, 'kangaroos');
    await rowLabel(page).tap();
    await expectTipFor(page, TOOLS.kangaroos);
    await expect(button(page, 'Remove Kangaroos')).toHaveText('Remove', { useInnerText: true });
    const box = await tip(page).boundingBox();
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(390);
    await rowLabel(page).tap();
    await expect(tip(page)).toBeHidden();
    await rowLabel(page).tap();
    await expect(tip(page)).toBeVisible();
    await page.locator('#stats').tap({ position: { x: 2, y: 2 } });
    await expect(tip(page)).toBeHidden();
  });
});
