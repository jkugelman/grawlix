import { test, expect } from '@playwright/test';
import { TOOLS, TOOL_CATEGORIES, DEFAULT_FAVORITES } from '../../site/src/engine/tools.js';
import { stubPublisherFetches, gotoApp, reloadApp, addTool, openToolIndex, mod } from './helpers.js';

const bar       = page => page.locator('#tool-bar');
const index     = page => page.locator('.tool-index');
const detail    = page => page.locator('.tool-detail');
const toolName  = (page, slug) => page.locator(`.tool-name[data-tool="${slug}"]`);
const favorites = page => page.locator('#tool-bar .tool-bar-favorite');
const favoriteSlugs = page => favorites(page).evaluateAll(bs => bs.map(b => b.dataset.tool));
const stack     = page => page.locator('#tool-stack .tool-row .tool-row-name');
const stored    = page => page.evaluate(() => JSON.parse(localStorage.getItem('grawlix_favoriteTools')));
const PHONE = { width: 390, height: 844 };

test.beforeEach(async ({ page }) => {
  await stubPublisherFetches(page);
});

async function fillTable(page) {
  await page.evaluate(() => window.__grawlixTest.addCustomWordlist({
    name: 'Many',
    entries: Array.from({ length: 400 }, (_, i) => `a${String(i).padStart(3, '0')}`),
    scores: Array(400).fill(50),
  }));
}

test('the index lists every tool once, under its category in order', async ({ page }) => {
  await gotoApp(page);
  await openToolIndex(page);
  const shown = await page.locator('.tool-index-list section').evaluateAll(ss => ss.map(s =>
    [s.getAttribute('aria-label'), [...s.querySelectorAll('.tool-name')].map(b => b.dataset.tool)]));
  expect(shown).toEqual(TOOL_CATEGORIES.map(c =>
    [c.label, Object.keys(TOOLS).filter(t => TOOLS[t].category === c.id)]));
});

test('clicking a name shows its card, and Add puts the tool on the stack', async ({ page }) => {
  await gotoApp(page);
  await openToolIndex(page);
  await toolName(page, 'kangaroos').click();
  await expect(detail(page)).toContainText(TOOLS.kangaroos.details);
  await expect(detail(page).locator('.tool-examples li')).toHaveCount(TOOLS.kangaroos.examples[0].out.length);
  await detail(page).getByRole('button', { name: 'Add Kangaroos' }).click();
  await expect(index(page)).toBeHidden();
  await expect(stack(page)).toHaveText(['Kangaroos']);
  await expect(page.locator('#tool-stack .tool-row input[type="text"]')).toBeFocused();
});

test('hovering previews a card; leaving the names brings back the selected one', async ({ page }) => {
  await gotoApp(page);
  await openToolIndex(page);
  await toolName(page, 'kangaroos').click();
  await toolName(page, 'joeys').hover();
  await expect(detail(page).locator('h2')).toContainText('Joeys');
  await toolName(page, 'kangaroos').hover();
  await expect(detail(page).locator('h2')).toContainText('Kangaroos');
  await toolName(page, 'joeys').hover();
  await page.locator('.tool-index-find input').hover();
  await expect(detail(page).locator('h2')).toContainText('Kangaroos');
});

test('typing finds a tool by name or purpose, and Enter adds it', async ({ page }) => {
  await gotoApp(page);
  await page.keyboard.press('Alt+KeyT');
  const find = page.locator('.tool-index-find input');
  await expect(find).toBeFocused();
  await page.keyboard.type('reverse backwards');
  await expect(toolName(page, 'semordnilap')).toHaveClass(/hit/);
  await expect(toolName(page, 'rhymes')).not.toHaveClass(/hit/);
  await find.fill('zzzz');
  await expect(index(page).locator('[role="status"]')).toHaveText('No tool matches that.');
  await page.keyboard.press('Enter');
  await expect(stack(page)).toHaveCount(0);
  await find.fill('weav');
  await page.keyboard.press('Enter');
  await expect(index(page)).toBeHidden();
  await expect(stack(page)).toHaveText(['Weave']);
});

test('arrow keys, Home and End move through the names from the find box', async ({ page }) => {
  await gotoApp(page);
  await page.keyboard.press('Alt+KeyT');
  const find = page.locator('.tool-index input');
  const press = async (key, name) => {
    await page.keyboard.press(key);
    const option = page.getByRole('option', { name, exact: true });
    await expect(option, key).toHaveAttribute('aria-selected', 'true');
    await expect(find).toHaveAttribute('aria-activedescendant', await option.getAttribute('id'));
    await expect(detail(page).locator('h2')).toContainText(name.replace(' favorite', ''));
    await expect(find).toBeFocused();
  };
  const box = slug => toolName(page, slug).boundingBox();
  await press('ArrowDown', 'Regex favorite');
  await press('ArrowUp', 'Search');
  await page.keyboard.press('ArrowRight');
  const right = await page.locator('.tool-name.selected').boundingBox();
  const start = await box('search');
  expect(right.x).toBeGreaterThan(start.x);
  expect(Math.abs(right.y - start.y)).toBeLessThan(start.height);
  await press('ArrowLeft', 'Search');
  await press('ArrowLeft', 'Search');
  await press('End', 'Reverse alphabetical');
  await press('Home', 'Search');
});

test('with text in the find box, left and right move its caret', async ({ page }) => {
  await gotoApp(page);
  await page.keyboard.press('Alt+KeyT');
  await page.keyboard.type('weve');
  const find = page.locator('.tool-index input');
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('Backspace');
  await expect(find).toHaveValue('wve');
});

test('Tab goes from the find box to the card, then leaves and closes the popup', async ({ page, browserName }) => {
  test.skip(browserName === 'webkit', 'WebKit on macOS skips buttons when tabbing, by system setting');
  await gotoApp(page);
  await page.keyboard.press('Alt+KeyT');
  await page.keyboard.press('Tab');
  await expect(detail(page).locator('.tool-info-add')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(detail(page).locator('.tool-info-favorite')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(detail(page).locator('.tool-info-favorite')).toBeFocused();
  await expect(index(page)).toBeVisible();
  await page.keyboard.press('Tab');
  await expect(index(page)).toBeHidden();
});

test('Escape closes the popup and returns to the Tools button', async ({ page }) => {
  await gotoApp(page);
  await page.keyboard.press('Alt+KeyT');
  await expect(index(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(index(page)).toBeHidden();
  await expect(page.locator('.tool-bar-open')).toBeFocused();
});

test('no shortcut reaches the page behind a dialog or the entry panel', async ({ page }) => {
  await gotoApp(page);
  const entryPanel = page.locator('#entry-panel.open');
  const pressAll = async () => {
    for (const key of ['Alt+KeyT', `${await mod(page)}+KeyK`, 'Alt+KeyS', 'Alt+KeyC']) {
      await page.keyboard.press(key);
      await expect(index(page), key).toBeHidden();
      expect(await page.evaluate(() => !!document.activeElement.closest('#app')), key).toBe(false);
    }
  };
  await page.locator('#btn-settings').click();
  await pressAll();
  await page.keyboard.press('Alt+KeyA');
  await expect(entryPanel).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(page.locator('dialog[open]')).toHaveCount(0);
  await page.keyboard.press('Alt+KeyA');
  await expect(entryPanel).toBeVisible();
  await pressAll();
});

test('Ctrl/Cmd+K opens the index', async ({ page }) => {
  await gotoApp(page);
  await page.keyboard.press(`${await mod(page)}+KeyK`);
  await expect(index(page)).toBeVisible();
});

test('on a phone, the popup fills the window below the bar however far the page is scrolled', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 545 });
  await gotoApp(page);
  await fillTable(page);
  await openToolIndex(page);
  for (const y of [0, 32, 90, 1500, 0]) {
    await page.evaluate(top => window.scrollTo(0, top), y);
    await expect.poll(async () => {
      const b = await index(page).boundingBox(), above = await bar(page).boundingBox();
      return [b.x, b.width, b.y - above.y - above.height, 545 - b.y - b.height].map(n => Math.abs(Math.round(n)));
    }, `scrolled to ${y}`).toEqual([0, 390, 0, 0]);
  }
});

test('on a phone, the popup follows the keyboard up and down with no scroll or window resize', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await gotoApp(page);
  await openToolIndex(page);
  const bottom = async () => { const b = await index(page).boundingBox(); return Math.round(b.y + b.height); };
  const keyboardLeaves = height => page.evaluate(h => {
    Object.defineProperty(visualViewport, 'height', { value: h, configurable: true });
    visualViewport.dispatchEvent(new Event('resize'));
  }, height);
  await expect.poll(bottom).toBe(844);
  await keyboardLeaves(500);
  await expect.poll(bottom).toBe(500);
  await keyboardLeaves(844);
  await expect.poll(bottom).toBe(844);
});

test('the popup opens below the bar even when the visible height is misreported', async ({ page }) => {
  await page.setViewportSize({ width: 868, height: 671 });   // an unfolded iPhone Duo, from the home screen
  await gotoApp(page);
  await page.evaluate(() => Object.defineProperty(visualViewport, 'height', { value: 200, configurable: true }));
  await openToolIndex(page);
  const gap = async () => {
    const b = await index(page).boundingBox(), above = await bar(page).boundingBox();
    return Math.round(b.y - above.y - above.height);
  };
  expect(await gap()).toBe(3);
  await page.evaluate(() => visualViewport.dispatchEvent(new Event('resize')));
  expect(await gap()).toBe(3);
});

for (const [name, viewport] of [['a phone', { width: 390, height: 545 }], ['a folded iPhone Duo on its side', { width: 594, height: 368 }]]) {
  test(`on ${name}, the card stays at the bottom of the window and the last tool scrolls clear of it`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await gotoApp(page);
    await fillTable(page);
    await openToolIndex(page);
    await toolName(page, 'rhymes').click();
    await expect(toolName(page, 'rhymes')).toBeInViewport({ ratio: 1 });
    // A phone has no pointer to hover the names scrolling by, each with a card of its own height.
    await page.mouse.move(0, 0);
    const card = async () => { const b = await detail(page).boundingBox(); return { top: b.y, bottom: Math.round(b.y + b.height) }; };
    expect((await card()).bottom).toBe(viewport.height);
    await page.evaluate(() => window.scrollTo(0, 1500));
    await expect.poll(async () => (await card()).bottom).toBe(viewport.height);
    await index(page).evaluate(el => { el.scrollTop = el.scrollHeight; });
    const last = await toolName(page, Object.keys(TOOLS).at(-1)).boundingBox();
    const { top, bottom } = await card();
    expect(bottom).toBe(viewport.height);
    expect(last.y + last.height).toBeLessThanOrEqual(top);
  });
}

test.describe('on a touch phone', () => {
  test.use({ viewport: { width: 390, height: 545 }, hasTouch: true });

  test('searching puts the card away and lists only the matches; a tap brings a card back', async ({ page, browserName }) => {
    test.skip(browserName !== 'webkit', 'only WebKit reports no hover here, which is what drops the keyboard');
    await gotoApp(page);
    await openToolIndex(page);
    await toolName(page, 'anagrams').click();
    await expect(detail(page)).toBeVisible();
    const find = page.locator('.tool-index input');
    await find.click();
    await expect(detail(page)).toBeHidden();
    await find.fill('off');
    await expect(page.locator('.tool-name:visible')).toHaveText([/Head off/, /Back off/]);
    await expect(detail(page)).toBeHidden();
    await toolName(page, 'back_off').click();
    await expect(detail(page).locator('h2')).toContainText('Back off');
    const card = await detail(page).boundingBox();
    expect(Math.round(card.y + card.height)).toBe(545);
    await expect(find).not.toBeFocused();
  });
});

test('on a phone, the ✕ closes the popup', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 545 });
  await gotoApp(page);
  await openToolIndex(page);
  await index(page).getByRole('button', { name: 'Close' }).click();
  await expect(index(page)).toBeHidden();
});

test('a phone opens to the bare list, and a tap brings up a card with one example', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 545 });
  await gotoApp(page);
  await openToolIndex(page);
  await expect(detail(page)).toBeHidden();
  await expect(page.locator('.tool-name.selected')).toHaveCount(0);
  await toolName(page, 'anagrams').click();
  await expect(detail(page)).toContainText(TOOLS.anagrams.details);
  await expect(detail(page).locator('.tool-examples li:visible')).toHaveCount(1);
  await detail(page).getByRole('button', { name: 'Add Anagrams' }).click();
  await expect(stack(page)).toHaveText(['Anagrams']);
});

test('unfolding a phone swaps the slim card for the full one, and the last tool still scrolls clear of it', async ({ page }) => {
  const examples = detail(page).locator('.tool-examples li:visible');
  const label = detail(page).locator('.tool-info-add .tool-info-label');
  await page.setViewportSize({ width: 382, height: 580 });   // a folded iPhone Duo
  await gotoApp(page);
  await openToolIndex(page);
  await toolName(page, 'twins').click();
  await expect(examples).toHaveCount(1);
  await expect(label).toBeHidden();

  await page.mouse.move(0, 0);   // off the names, which move under it and would preview another card
  await page.setViewportSize({ width: 669, height: 819 });   // the same phone unfolded
  await expect(examples).toHaveCount(TOOLS.twins.examples.flatMap(e => e.out).length);
  await expect(label).toBeVisible();
  await expect(detail(page).locator('.tool-info-favorite')).toContainText('Favorite');
  await expect(examples.last()).toBeInViewport({ ratio: 0.9 });
  await expect(detail(page).locator('.tool-info-add')).toBeInViewport({ ratio: 1 });
  await expect.poll(async () => { const b = await detail(page).boundingBox(); return Math.round(b.y + b.height); }).toBe(819);
  await expect.poll(async () => {
    await index(page).evaluate(el => { el.scrollTop = el.scrollHeight; });
    const last = await toolName(page, Object.keys(TOOLS).at(-1)).boundingBox();
    return last.y + last.height - (await detail(page).boundingBox()).y;
  }).toBeLessThanOrEqual(0);
});

test('screen readers get a listbox grouped by category, each tool described by its card', async ({ page }) => {
  await gotoApp(page);
  await openToolIndex(page);
  const listbox = page.getByRole('listbox', { name: 'Tools' });
  for (const { label } of TOOL_CATEGORIES) await expect(listbox.getByRole('group', { name: label })).toBeVisible();
  await expect(listbox.getByRole('option')).toHaveCount(Object.keys(TOOLS).length);
  await toolName(page, 'kangaroos').click();
  await expect(toolName(page, 'kangaroos')).toHaveAccessibleDescription(`${TOOLS.kangaroos.desc}.`);
});

test('in a short, wide window the card scrolls its examples and keeps its buttons in view', async ({ page }) => {
  await page.setViewportSize({ width: 945, height: 535 });   // an unfolded iPhone Duo
  await gotoApp(page);
  await fillTable(page);
  await openToolIndex(page);
  await toolName(page, 'twins').click();
  await expect(detail(page).locator('.tool-info-add')).toBeInViewport({ ratio: 1 });
  const last = detail(page).locator('.tool-examples li').last();
  await last.scrollIntoViewIfNeeded();
  await expect(last).toBeInViewport({ ratio: 0.9 });
  await expect(detail(page).locator('.tool-info-add')).toBeInViewport({ ratio: 1 });
});

test('in a window too short for a pinned card, everything can still be scrolled to', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 256 });   // 1280x1024 at 400% zoom
  await gotoApp(page);
  await fillTable(page);
  await openToolIndex(page);
  await expect.poll(async () => { const b = await index(page).boundingBox(); return b.y + b.height; }).toBeLessThanOrEqual(256);
  await toolName(page, 'reverse_alphabetical').click();
  await expect(detail(page).locator('h2')).toBeInViewport();
  await detail(page).locator('.tool-info-add').click();
  await expect(stack(page)).toHaveText(['Reverse alphabetical']);
});

for (const [name, viewport] of [['a laptop', { width: 1280, height: 715 }], ['a phone', PHONE]]) {
  test(`on ${name}, the ✕ at the top right closes the index`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await gotoApp(page);
    await openToolIndex(page);
    const close = index(page).getByRole('button', { name: 'Close' });
    const popup = await index(page).boundingBox(), x = await close.boundingBox();
    expect(popup.x + popup.width - x.x - x.width).toBeLessThan(40);
    expect(x.y - popup.y).toBeLessThan(40);
    await close.click();
    await expect(index(page)).toBeHidden();
  });
}

test('a click anywhere outside the index closes it', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });   // room for the table below the index
  await gotoApp(page);
  await fillTable(page);
  const spots = {
    header: () => page.locator('header').click({ position: { x: 400, y: 20 } }),
    'wordlist bar': () => page.locator('#wordlist-bar').click({ position: { x: 600, y: 10 } }),
    'empty tool bar': async () => {
      const box = await bar(page).boundingBox();
      await page.mouse.click(box.x + box.width - 10, box.y + box.height / 2);
    },
    table: async () => {
      const box = await index(page).boundingBox();
      await page.mouse.click(box.x + 300, box.y + box.height + 20);
    },
  };
  for (const [spot, click] of Object.entries(spots)) {
    await openToolIndex(page);
    await click();
    await expect(index(page), spot).toBeHidden();
  }
  await openToolIndex(page);
  await page.locator('.tool-bar-open').click();
  await expect(index(page)).toBeHidden();
});

test('hovering the Tools button colors it like a favorite, open or not', async ({ page }) => {
  await gotoApp(page);
  const background = loc => loc.evaluate(el => getComputedStyle(el).backgroundColor);
  const tools = page.locator('.tool-bar-open');
  await favorites(page).first().hover();
  const hovered = await background(favorites(page).first());
  await tools.hover();
  expect(await background(tools)).toBe(hovered);
  await tools.click();
  expect(await background(tools)).toBe(hovered);
});

test.describe('with a tool already grouping', () => {
  const REASON = 'Only one tool can group results at a time, and Anagrams already does.';
  const reason = page => detail(page).locator('.tool-info-conflict');
  const FORCE = { force: true };   // Playwright won't click an aria-disabled button otherwise

  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('grawlix_favoriteTools', JSON.stringify(['stress_shift'])));
    await gotoApp(page);
    await addTool(page, 'anagrams');
    await page.locator('#tool-stack .tool-row-all-toggle').click();
    await expect(page.locator('#tool-stack .tool-row-all-toggle.active')).toHaveCount(1);
  });

  test('a tool that always groups is dimmed, and its card says why it can\'t be added', async ({ page }) => {
    await openToolIndex(page);
    await expect(toolName(page, 'stress_shift')).toHaveAttribute('aria-disabled', 'true');
    await expect(toolName(page, 'cryptogram')).toHaveAttribute('aria-disabled', 'false');
    await toolName(page, 'cryptogram').click();
    await expect(reason(page)).toHaveCount(0);
    await toolName(page, 'stress_shift').dblclick(FORCE);
    await expect(reason(page)).toHaveText(REASON);
    await expect(reason(page)).toHaveClass(/nudge/);
    await detail(page).locator('.tool-info-add').click(FORCE);
    await page.keyboard.press('Enter');
    await expect(index(page)).toBeVisible();
    await expect(stack(page)).toHaveText(['Anagrams']);
  });

  test('a blocked favorite says why when clicked, and works once the other tool is gone', async ({ page }) => {
    const favorite = favorites(page).first();
    await expect(favorite).toHaveAttribute('aria-disabled', 'true');
    await favorite.click(FORCE);
    await expect(page.locator('.toast', { hasText: REASON })).toBeVisible();
    await expect(stack(page)).toHaveText(['Anagrams']);
    await page.locator('#tool-stack .tool-row-remove').click();
    await expect(favorite).toHaveAttribute('aria-disabled', 'false');
    await favorite.click();
    await expect(stack(page)).toHaveText(['Stress shift']);
  });

  test('a second ✱ is refused with the reason', async ({ page }) => {
    await addTool(page, 'letter_bank');
    await page.locator('.tool-row[data-tool="letter_bank"] .tool-row-all-toggle').click(FORCE);
    await expect(page.locator('.toast', { hasText: REASON })).toBeVisible();
    await expect(page.locator('#tool-stack .tool-row-all-toggle.active')).toHaveCount(1);
  });
});

test('a ✱ that filters rather than groups blocks a tool in its own words', async ({ page }) => {
  await gotoApp(page);
  await addTool(page, 'initialisms');
  await page.locator('#tool-stack .tool-row-all-toggle').click();
  await openToolIndex(page);
  await toolName(page, 'stress_shift').click({ force: true });
  await expect(detail(page).locator('.tool-info-conflict'))
    .toHaveText('Only one tool can show all results at a time, and Initialisms already does.');
});

test('a favorite adds its tool from the bar in one click', async ({ page }) => {
  await gotoApp(page);
  expect(await favoriteSlugs(page)).toEqual(DEFAULT_FAVORITES);
  await favorites(page).first().click();
  await expect(stack(page)).toHaveText([TOOLS[DEFAULT_FAVORITES[0]].name]);
  expect(await stored(page)).toBeNull();
});

test('starring adds to the end of the bar and unstarring removes, across a reload', async ({ page }) => {
  await gotoApp(page);
  await openToolIndex(page);
  await toolName(page, 'weave').click();
  await detail(page).locator('.tool-info-favorite').click();
  await expect(toolName(page, 'weave').locator('.tool-star')).toBeVisible();
  await toolName(page, 'regex').click();
  await detail(page).locator('.tool-info-favorite').click();
  const expected = [...DEFAULT_FAVORITES.filter(t => t !== 'regex'), 'weave'];
  expect(await favoriteSlugs(page)).toEqual(expected);
  await reloadApp(page);
  expect(await favoriteSlugs(page)).toEqual(expected);
});

test('starring a tool found by searching keeps the search results', async ({ page }) => {
  await gotoApp(page);
  await openToolIndex(page);
  await page.locator('.tool-index input').fill('anagram');
  const hits = page.locator('.tool-name.hit');
  const found = await hits.evaluateAll(bs => bs.map(b => b.dataset.tool));
  expect(found.length).toBeGreaterThan(0);
  await detail(page).getByRole('button', { name: 'Favorite' }).click();
  await expect(page.locator('.tool-name.selected .tool-star')).toHaveCount(1);
  expect(await hits.evaluateAll(bs => bs.map(b => b.dataset.tool))).toEqual(found);
  await expect(page.locator('.tool-index-list section.hit')).not.toHaveCount(0);
});

test('clearing every favorite leaves a hint, and unknown slugs are skipped but kept', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('grawlix_favoriteTools', '["a_lab_tool","rebus"]'));
  await gotoApp(page);
  expect(await favoriteSlugs(page)).toEqual(['rebus']);
  await openToolIndex(page);
  await toolName(page, 'rebus').click();
  await detail(page).locator('.tool-info-favorite').click();
  await expect(bar(page).locator('.tool-bar-hint')).toBeVisible();
  expect(await stored(page)).toEqual(['a_lab_tool']);
});

for (const [name, viewport] of [['desktop', { width: 1280, height: 800 }], ['a phone', PHONE]]) {
  test(`on ${name}, the bar stays pinned and the bands below it stack without overlapping`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await gotoApp(page);
    await fillTable(page);
    await addTool(page, 'same_consonants');
    await page.evaluate(() => window.scrollTo(0, 1500));
    const tops = () => page.evaluate(() =>
      ['#tool-bar', '#tool-stack', '#stats', '.sticky-stack > .entry-headers'].map(s => {
        const r = document.querySelector(s).getBoundingClientRect();
        return [Math.round(r.top), Math.round(r.bottom)];
      }));
    const boxGap = await page.evaluate(() => parseInt(getComputedStyle(document.documentElement).getPropertyValue('--box-gap'), 10));
    expect(boxGap).toBeGreaterThan(0);
    // The gap above the tools pins only where there are side gutters.
    const sideGutter = (await page.locator('#tool-bar').boundingBox()).x;
    expect(sideGutter > 0).toBe(name === 'desktop');
    await expect.poll(async () => (await tops())[0][0]).toBe(sideGutter > 0 ? 0 : -boxGap);
    const bands = await tops();
    // The stats bar starts the entries box, a gap below the tools box.
    for (let i = 1; i < bands.length; i++) expect(bands[i][0], `band ${i}`).toBe(bands[i - 1][1] + (i === 2 ? boxGap : 0));
    expect(await page.evaluate(() => parseInt(getComputedStyle(document.documentElement).getPropertyValue('--pinned-h'), 10)))
      .toBe(bands.at(-1)[1]);
  });

  test(`on ${name}, the open index fits the window, with every name and the card's buttons reachable`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await gotoApp(page);
    await fillTable(page);
    await page.evaluate(() => window.scrollTo(0, 1500));
    await openToolIndex(page);
    const box = await index(page).boundingBox();
    expect(box.y + box.height).toBeLessThanOrEqual(viewport.height);
    expect(box.width).toBeLessThanOrEqual(viewport.width);
    for (const slug of ['search', 'stress_shift', 'reverse_alphabetical']) {
      // Not locator.click(), which scrolls the page itself to reach the name.
      await toolName(page, slug).evaluate(el => el.click());
      await expect(detail(page).locator('.tool-info-add')).toBeInViewport({ ratio: 1 });
      expect(await toolName(page, slug).evaluate(el => {
        const r = el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(r.left + 20, r.top + r.height / 2));
      }), `${slug} is not covered`).toBe(true);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
    expect(await page.evaluate(() => window.scrollY)).toBe(1500);
  });
}
