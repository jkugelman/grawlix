import { test, expect } from '@playwright/test';
import { stubPublisherFetches, gotoApp } from './helpers.js';

// In each window the trigger sits low enough that there's more room above it than below.
const DROPDOWNS = [
  { name: 'the match mode menu', trigger: page => page.locator('.search-bar .choice-arrow'), menu: '.choice-menu:popover-open', last: 'button' },
  { name: 'the Share panel', trigger: page => page.locator('#stats .more-menu-labeled', { hasText: 'Share' }), menu: '.copy-popover', last: '.copy-row-btn' },
];

for (const { name, trigger, menu, last } of DROPDOWNS) {
  test(`${name} opens below its button low in the window, and scrolls to its last item`, async ({ page }) => {
    await stubPublisherFetches(page);
    await gotoApp(page);
    const button = trigger(page);
    const at = await button.boundingBox();
    const height = Math.ceil(at.y + at.height) + 110;
    await page.setViewportSize({ width: 1000, height });
    await button.click();
    const panel = page.locator(menu);
    await expect(panel).toBeVisible();
    const box = await panel.boundingBox(), above = await button.boundingBox();
    expect(box.y).toBeGreaterThanOrEqual(above.y + above.height);
    expect(box.y + box.height).toBeLessThanOrEqual(height);
    const item = panel.locator(last).last();
    await item.scrollIntoViewIfNeeded();
    await expect(item).toBeInViewport({ ratio: 0.9 });
  });
}
