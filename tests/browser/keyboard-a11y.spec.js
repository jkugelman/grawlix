// Keyboard and screen reader behavior: where focus goes, and what gets announced.

import { test, expect } from '@playwright/test';
import {
  stubPublisherFetches, gotoApp, scopeTo, openManagePanel, openRescoreEditor,
} from './helpers.js';

test.beforeEach(async ({ page }) => {
  await stubPublisherFetches(page);
  await gotoApp(page);
});

const setStack = async (page, stack) => {
  await page.evaluate(s => window.__grawlixTest.setStack(s), stack);
  await page.evaluate(() => window.__grawlixTest.pipelineIdle());
};
const addList = (page, name = 'Alpha', entries = ['ocean', 'canoe', 'tide']) => page.evaluate(([n, e]) =>
  window.__grawlixTest.addCustomWordlist({ name: n, entries: e, scores: e.map(() => 60) }), [name, entries]);
const focused = page => page.locator(':focus');
const ringed = page => page.evaluate(() => document.activeElement.matches(':focus-visible'));

test.describe('menus', () => {
  test('the wordlist selector is worked with the arrow keys', async ({ page }) => {
    await addList(page);
    const trigger = page.locator('#wordlist-bar .wls-trigger');
    const menu = page.locator('#wordlist-bar .wls-menu');
    await trigger.focus();
    await page.keyboard.press('Enter');
    await expect(menu.getByRole('listbox', { name: 'Wordlists' })).toBeVisible();
    await expect(focused(page)).toHaveAttribute('aria-selected', 'true');
    await expect(focused(page)).toContainText('All Wordlists');

    await page.keyboard.press('ArrowDown');
    await expect(focused(page)).toContainText('My Edits');
    await page.keyboard.press('End');
    await expect(focused(page)).toContainText('Alpha');
    await page.keyboard.press('Home');
    await expect(focused(page)).toContainText('All Wordlists');
    await page.keyboard.press('Escape');
    await expect(menu).toBeHidden();
    await expect(trigger).toBeFocused();

    await page.keyboard.press('Enter');
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
    await expect(page.locator('#wordlist-bar .wls-trigger-label')).toHaveText('Alpha');
    await expect(menu).toBeHidden();
    await expect(trigger).toBeFocused();
  });

  test('a menu opened with the mouse shows no focus ring', async ({ page }) => {
    await page.locator('#wordlist-bar .wls-trigger').click();
    await expect(focused(page)).toHaveAttribute('role', 'option');
    expect(await ringed(page)).toBe(false);
  });

  test('the match mode menu focuses the current mode, and gives focus back', async ({ page }) => {
    const trigger = page.locator('.search-bar .choice-arrow');
    await trigger.focus();
    await page.keyboard.press('Enter');
    await expect(focused(page)).toHaveAttribute('aria-checked', 'true');
    await page.keyboard.press('ArrowDown');
    const picked = await focused(page).textContent();
    await page.keyboard.press('Enter');
    await expect(trigger).toBeFocused();
    expect(picked).toContain(await page.locator('.search-bar .choice-label').textContent());
  });

  test('Share focuses its first button, and Escape goes back a level at a time', async ({ page }) => {
    const share = page.locator('#stats .more-menu-labeled');
    const popover = page.locator('.copy-popover');
    await share.focus();
    await page.keyboard.press('Enter');
    await expect(popover.getByRole('button', { name: 'Copy markdown link' })).toBeFocused();

    const arrow = popover.locator('.split-btn-arrow');
    await arrow.focus();
    await page.keyboard.press('Enter');
    await expect(popover.getByRole('menuitem', { name: 'Download as wordlist' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(arrow).toBeFocused();
    await expect(popover).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(popover).toBeHidden();
    await expect(share).toBeFocused();
  });
});

test.describe('toasts', () => {
  test('Alt-U reaches Undo, which holds the toast open and gives focus back', async ({ page }) => {
    await page.clock.install();
    await addList(page);
    await page.evaluate(() => window.__grawlixTest.saveMyEdit('gull', 'gull', 70, ''));
    await scopeTo(page, 'My Edits');
    const row = page.locator('#vs-host .entry-row').first();
    await row.locator('.atom-len').click();
    await page.keyboard.press('Delete');
    const undo = page.locator('#toast-container').getByRole('button', { name: 'Undo' });
    await expect(undo).toBeVisible();
    await expect(page.locator('#toast-container')).toHaveAttribute('role', 'status');
    const before = await page.evaluateHandle(() => document.activeElement);

    await page.keyboard.press('Alt+u');
    await expect(undo).toBeFocused();
    await page.clock.fastForward(20000);
    await expect(undo).toBeVisible();

    await page.keyboard.press('Enter');
    await expect.poll(() => page.evaluate(() => window.__grawlixTest.getWordlist('My Edits').entries.length)).toBe(1);
    expect(await page.evaluate(el => document.activeElement === el, before)).toBe(true);
  });

  for (const mac of [true, false]) {
    test(`Alt-U leaves typing alone ${mac ? 'on a Mac' : 'elsewhere'}`, async ({ page }) => {
      await page.addInitScript(platform => {
        Object.defineProperty(navigator, 'userAgentData', { value: undefined });
        Object.defineProperty(navigator, 'platform', { value: platform });
      }, mac ? 'MacIntel' : 'Win32');
      await page.reload();
      await page.evaluate(() => window.__grawlixTest.pipelineIdle());
      expect(await page.evaluate(() => window.__grawlixTest.isMac())).toBe(mac);

      const search = page.locator('.search-bar input[data-key="pattern"]');
      const undo = page.locator('#toast-container').getByRole('button', { name: 'Undo' });
      const pageTakesKey = () => page.evaluate(() => !document.activeElement.dispatchEvent(
        new KeyboardEvent('keydown', { code: 'KeyU', key: 'Dead', altKey: true, bubbles: true, cancelable: true })));

      await search.focus();
      expect(await pageTakesKey()).toBe(false);
      await expect(search).toBeFocused();

      await addList(page);
      await page.evaluate(() => window.__grawlixTest.saveMyEdit('gull', 'gull', 70, ''));
      await scopeTo(page, 'My Edits');
      await page.locator('#vs-host .entry-row').first().locator('.atom-len').click();
      await page.keyboard.press('Delete');
      await expect(undo).toBeVisible();
      await search.focus();
      expect(await pageTakesKey()).toBe(!mac);
      await expect(mac ? search : undo).toBeFocused();

      await page.locator('#btn-help').focus();
      expect(await pageTakesKey()).toBe(true);
      await expect(undo).toBeFocused();
    });
  }
});

test.describe('the tool stack', () => {
  test('removing and reversing keep focus in place', async ({ page }) => {
    await setStack(page, [{ tool: 'kangaroos' }, { tool: 'anagrams' }]);
    const removes = page.locator('.tool-row-remove');
    await removes.first().focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('.tool-row')).toHaveCount(1);
    await expect(removes.first()).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.locator('.tool-row')).toHaveCount(0);
    await expect(page.locator('.tool-bar-open')).toBeFocused();
  });

  test('rolling the Twins dice keeps focus on the dice', async ({ page }) => {
    await addList(page);
    await setStack(page, [{ tool: 'twins' }]);
    const dice = page.locator('.tool-row-dice');
    await dice.focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('.tool-row input[data-key="entry"]')).not.toHaveValue('');
    await expect(dice).toBeFocused();
  });

  test('rows, boxes and toggles have steady names', async ({ page }) => {
    await setStack(page, [{ tool: 'rhymes', params: { entry: 'ocean' } }]);
    const row = page.getByRole('group', { name: 'Rhymes' });
    await expect(row.getByRole('textbox', { name: 'Rhymes entry' })).toHaveValue('ocean');
    const all = row.getByRole('button', { name: 'Show all' });
    await expect(all).toHaveAttribute('aria-pressed', 'false');
    await all.click();
    await expect(all).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByRole('textbox', { name: 'Scores', exact: true })).toBeVisible();
    await expect(page.getByRole('textbox', { name: 'Lengths', exact: true })).toBeVisible();
  });

  test('the match slider says its setting and points at its help', async ({ page }) => {
    await setStack(page, [{ tool: 'rhymes', params: { entry: 'ocean' } }]);
    const slider = page.getByRole('slider', { name: 'Rhymes match' });
    const ticks = await page.locator('.tool-row-range-ticks span').allTextContents();
    await slider.focus();
    await page.keyboard.press('Home');
    await expect(slider).toHaveAttribute('aria-valuetext', ticks[0]);
    await page.keyboard.press('ArrowRight');
    await expect(slider).toHaveAttribute('aria-valuetext', ticks[1]);
    await expect(slider).toHaveCSS('outline-style', 'solid');

    await setStack(page, [{ tool: 'spoonerisms' }]);
    await expect(page.getByRole('slider', { name: 'Spoonerisms match' })).toHaveAccessibleDescription(/Loose/);
  });

  test('a bad score range is marked invalid', async ({ page }) => {
    const scores = page.locator('#score-range-input');
    await scores.fill('x');
    await expect(scores).toHaveAttribute('aria-invalid', 'true');
    await scores.fill('50+');
    await expect(scores).toHaveAttribute('aria-invalid', 'false');
  });

  test('closed help popups are out of the tab order', async ({ page }) => {
    await setStack(page, [{ tool: 'rebus' }]);
    const symbol = page.locator('input[data-symbol-suggest]');
    const cell = page.locator('.symbol-cell').first();
    await symbol.focus();
    await expect(cell).toBeVisible();
    await page.locator('#score-range-input').focus();
    await expect(cell).toHaveCSS('visibility', 'hidden');
  });
});

test('result counts are announced for plain and grouped results', async ({ page }) => {
  await addList(page);
  const status = page.locator('[data-announce="results"]');
  await setStack(page, [{ tool: 'search', params: { pattern: 'ocean' } }]);
  await expect(status).toHaveText('1 entry');
  await setStack(page, [{ tool: 'anagrams', params: {}, grouped: true }]);
  await expect(status).toHaveText('2 entries in 1 group');
  await setStack(page, [{ tool: 'search', params: { pattern: 'zzz' } }]);
  await expect(status).toHaveText('No matches');
});

test.describe('the entry panel', () => {
  test('is a named dialog over an inert page, and gives focus back', async ({ page }) => {
    const fab = page.locator('#add-fab');
    await fab.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('dialog', { name: 'Add entry' })).toBeVisible();
    await expect(page.locator('main')).toHaveJSProperty('inert', true);
    await expect(page.locator('header').first()).toHaveJSProperty('inert', true);
    await page.keyboard.press('Escape');
    await expect(page.locator('main')).toHaveJSProperty('inert', false);
    await expect(fab).toBeFocused();
  });

  test('Back frees the page too, and a panel opened to read takes focus itself', async ({ page }) => {
    await addList(page);
    await page.locator('#vs-host .entry-row .atom-entry').first().click();
    const panel = page.locator('#entry-panel');
    await expect(panel.locator(':focus')).toHaveCount(1);
    await page.goBack();
    await expect(panel).toBeHidden();
    await expect(page.locator('main')).toHaveJSProperty('inert', false);
    await expect(page.locator('.entries-table-rows')).toBeFocused();
    await page.goForward();
    await expect(panel).toBeFocused();
  });
});

test.describe('Manage wordlists', () => {
  test('a list opens and closes from the keyboard, landing back on it', async ({ page }) => {
    await addList(page);
    await openManagePanel(page);
    const card = page.locator('#manage-dialog .wordlist-card', { hasText: 'Alpha' });
    await card.locator('.card-info').focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('#manage-dialog .manage-detail')).toBeVisible();
    await expect(focused(page)).toHaveAccessibleName(/back|wordlists/i);
    await page.keyboard.press('Enter');
    await expect(card.locator('.card-info')).toBeFocused();

    const toggle = card.locator('input[type="checkbox"]');
    await toggle.focus();
    await page.keyboard.press('Space');
    await expect(toggle).not.toBeChecked();
    await expect(toggle).toBeFocused();
  });

  test('a rule note is edited, and a rule deleted, without losing focus', async ({ page }) => {
    await openRescoreEditor(page);
    const rules = page.locator('#manage-dialog .manage-rules');
    const note = rules.locator('.rule-note-text').first();
    await note.focus();
    await page.keyboard.press('Enter');
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type('great');
    await page.keyboard.press('Enter');
    await expect(rules.getByRole('button', { name: 'Note: great' })).toBeFocused();

    const dels = rules.locator('.rule-del');
    const count = await dels.count();
    await dels.first().focus();
    await page.keyboard.press('Enter');
    await expect(dels).toHaveCount(count - 1);
    await expect(dels.first()).toBeFocused();
  });
});

test('the import drop zone is a button that opens the file picker', async ({ page }) => {
  // Playwright doesn't wait for its file chooser hook to be in place, so listening
  // right before the key press can miss the event.
  const chooser = page.waitForEvent('filechooser');
  await openManagePanel(page);
  await page.locator('#manage-dialog').getByRole('button', { name: /Add wordlist/ }).click();
  const zone = page.locator('dialog[open] .cfg-drop-zone').last();
  await zone.focus();
  await page.keyboard.press('Enter');
  await chooser;
});
