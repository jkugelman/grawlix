'use strict';

// ─── Tool index ───────────────────────────────────────────────────────────────

import { esc } from '../core/util.js';
import { hoverCapable } from '../core/platform.js';
import { TOOLS, TOOL_CATEGORIES } from '../engine/tools.js';
import { renderExample, exampleArrow, switchedInfo } from '../engine/tool-examples.js';
import { findTools } from '../engine/tool-finder.js';
import { favoriteTools, toggleFavorite } from '../data/favorites.js';
import { isNewTool } from '../data/new-tools.js';
import { buildMenuCaretHTML, buildClearableInputHTML, syncClearButton, openMenu, closeMenus, isMenuOpen } from './components.js';
import { ToolStack, buildToolLabelHTML } from './tool-stack.js';

function buildOpenButtonHTML() {
  return `<button type="button" class="bar-btn tool-bar-open" aria-haspopup="dialog" aria-expanded="false" title="Tools (Alt-T)">
      ${buildToolLabelHTML({ icon: '<svg width="16" height="16" aria-hidden="true"><use href="#icon-wrench"/></svg>', name: 'Tools' })}
      ${buildMenuCaretHTML()}
    </button>`;
}

function buildFavoritesHTML(slugs) {
  if (!slugs.length) return '<span class="tool-bar-hint">Star a tool and it stays here.</span>';
  return slugs.map(slug =>
    `<button type="button" class="bar-btn tool-bar-favorite" data-tool="${esc(slug)}">${buildToolLabelHTML(TOOLS[slug])}</button>`).join('');
}

export function buildToolBarHTML(slugs) {
  return `${buildOpenButtonHTML()}<div class="tool-bar-favorites">${buildFavoritesHTML(slugs)}</div>`;
}

function buildExamplesHTML(tool) {
  const rows = (tool.examples ?? []).flatMap(({ in: input, out, note }) => out.map((o, i) => `<li>
      ${input ? `<span class="tool-example-in">${i ? '' : renderExample(input)}</span><span class="example-sep">${i ? '' : exampleArrow(tool)}</span>` : ''}
      <span class="tool-example-out">${renderExample(o)}${note ? ` <small>${esc(note)}</small>` : ''}</span>
    </li>`));
  const paired = tool.examples?.some(e => e.in);
  return `<ul class="tool-examples${paired ? ' paired' : ''}">${rows.join('')}</ul>`;
}

function buildAddButtonHTML(slug, conflictId) {
  const { name } = TOOLS[slug];
  const blocked = conflictId ? ` aria-disabled="true" aria-describedby="${conflictId}"` : '';
  return `<button type="button" class="primary tool-info-add" aria-label="Add ${esc(name)}"${blocked}>Add<span class="tool-info-label">${esc(name)}</span></button>`;
}

function buildInvertButtonHTML({ active, canInvert }) {
  return `<button type="button" class="tool-info-invert" aria-pressed="${active}"`
    + (canInvert ? ' title="Exclude matches"' : ' disabled title="Inverting needs a filter — clear the replacement"')
    + `><svg width="13" height="13" aria-hidden="true"><use href="#icon-ban"/></svg>Invert results</button>`;
}

function buildReverseButtonHTML(target) {
  return `<button type="button" class="tool-info-reverse"><svg width="13" height="13" aria-hidden="true"><use href="#icon-swap"/></svg>Switch to ${esc(target)}</button>`;
}

// `add` offers to add the tool. For a stack row, `invert` is its
// ToolStack.invertState() and `reverse` its ToolStack.reverseState().
export function buildToolInfoHTML(slug, { add, invert, reverse, descId }) {
  const tool = reverse?.active ? switchedInfo(TOOLS[slug]) : TOOLS[slug];
  const favorite = favoriteTools().includes(slug);
  const conflict = add && ToolStack.addConflict(slug);
  const conflictId = conflict ? `${descId}-conflict` : '';
  return `<p><span id="${descId}">${esc(tool.desc)}.</span> ${tool.details ?? ''}</p>
    ${buildExamplesHTML(tool)}
    ${conflict ? `<p class="tool-info-conflict" id="${conflictId}">${esc(conflict)}</p>` : ''}
    <div class="tool-info-actions">
      ${add ? buildAddButtonHTML(slug, conflictId) : ''}
      <button type="button" class="tool-info-favorite" aria-label="Favorite" aria-pressed="${favorite}"><span class="tool-star" aria-hidden="true">${favorite ? '★' : '☆'}</span><span class="tool-info-label">Favorite</span></button>
      ${invert ? buildInvertButtonHTML(invert) : ''}
      ${reverse ? buildReverseButtonHTML(tool.reverseName) : ''}
    </div>`;
}

function buildListHTML(favorites) {
  return TOOL_CATEGORIES.map(cat => {
    const slugs = Object.keys(TOOLS).filter(slug => TOOLS[slug].category === cat.id);
    if (!slugs.length) return '';
    const names = slugs.map(slug => `<button type="button" class="tool-name" id="tool-name-${esc(slug)}" role="option" aria-selected="false" tabindex="-1" data-tool="${esc(slug)}">
        ${buildToolLabelHTML(TOOLS[slug])}${isNewTool(slug) ? '<span class="tool-new">New</span>' : ''}${favorites.includes(slug) ? '<span class="tool-star" role="img" aria-label="favorite">★</span>' : ''}
      </button>`).join('');
    return `<section role="group" aria-label="${esc(cat.label)}"><div class="tool-index-heading" aria-hidden="true">${esc(cat.label)}</div>${names}</section>`;
  }).join('');
}

export const ToolIndex = (() => {
  let bar, openBtn, favorites, panel, findInput, noMatch, list, detail;
  // `shown` follows the mouse over the names; `selected` is where it returns.
  let selected = null;
  let shown = Object.keys(TOOLS)[0];

  const names = () => [...list.querySelectorAll('.tool-name')];
  const nameOf = slug => list.querySelector(`.tool-name[data-tool="${CSS.escape(slug)}"]`);
  const onPhone = () => window.matchMedia('(max-width: 759px)').matches;
  const searching = () => !!findInput.value.trim();

  // On phones the card floats over the list, which needs room to scroll clear of it.
  const reserveCardRoom = () => panel.style.setProperty('--tool-card-h', `${detail.offsetHeight}px`);

  function show(slug) {
    shown = slug;
    detail.innerHTML = `<h2>${buildToolLabelHTML(TOOLS[slug])}</h2>
      ${buildToolInfoHTML(slug, { add: true, descId: 'tool-detail-desc' })}`;
    detail.scrollTop = 0;
    reserveCardRoom();
  }

  function select(slug) {
    selected = slug;
    const name = slug && nameOf(slug);
    for (const b of names()) {
      b.classList.toggle('selected', b === name);
      b.setAttribute('aria-selected', String(b === name));
      b.removeAttribute('aria-describedby');
    }
    detail.hidden = !slug;
    if (!slug) { reserveCardRoom(); findInput.removeAttribute('aria-activedescendant'); return; }
    show(slug);
    name.setAttribute('aria-describedby', 'tool-detail-desc tool-detail-desc-conflict');
    findInput.setAttribute('aria-activedescendant', name.id);
    name.scrollIntoView({ block: 'nearest' });
  }

  function markHits() {
    const hits = findTools(findInput.value, favoriteTools());
    list.classList.toggle('searching', searching());
    for (const b of names()) b.classList.toggle('hit', hits.includes(b.dataset.tool));
    for (const s of list.querySelectorAll('section')) s.classList.toggle('hit', !!s.querySelector('.hit'));
    return hits;
  }

  function applyFind() {
    const hits = markHits();
    // Text swapped into a standing live region; one revealed with its text goes unread.
    noMatch.textContent = hits.length ? '' : 'No tool matches that.';
    if (!hits.length) findInput.removeAttribute('aria-activedescendant');
    if (hits.length) select(onPhone() ? null : searching() ? hits[0] : selected ?? shown);
  }

  function renderFavorites() {
    const slugs = favoriteTools();
    favorites.innerHTML = buildFavoritesHTML(slugs);
    list.innerHTML = buildListHTML(slugs);
    markHits();
    refresh();
  }

  function toggleStar(slug) {
    toggleFavorite(slug);
    renderFavorites();
  }

  // aria-disabled, not disabled: a blocked tool still answers a click with the reason.
  function refresh() {
    for (const b of [...favorites.querySelectorAll('.tool-bar-favorite'), ...names()]) {
      b.setAttribute('aria-disabled', String(!!ToolStack.addConflict(b.dataset.tool)));
    }
    if (isMenuOpen(panel)) show(shown);
  }

  function open() {
    if (isMenuOpen(panel)) { findInput.focus({ preventScroll: true }); return; }
    const shortWindow = window.matchMedia('(max-height: 500px)').matches;
    if (shortWindow) bar.scrollIntoView();   // the header above it would take half the room
    openMenu(panel, openBtn, {
      anchor: bar, align: 'left', stayOpen: true, ...(onPhone() && { offset: 0, margin: 0 }),
    });
    list.innerHTML = buildListHTML(favoriteTools());   // which tools are new changes after mount
    refresh();
    findInput.value = '';
    syncClearButton(findInput);
    applyFind();
    panel.scrollTop = 0;
    // On touch, focusing would raise the keyboard over the index.
    if (hoverCapable().matches) findInput.focus({ preventScroll: true });
  }

  function add(slug) {
    closeMenus();
    ToolStack.add(slug);
  }

  // The card already says why a tool is blocked, so a try at adding it only points there.
  function addShown() {
    const conflict = detail.querySelector('.tool-info-conflict');
    if (!conflict) { add(shown); return; }
    conflict.classList.remove('nudge');
    void conflict.offsetWidth;   // restart the animation
    conflict.classList.add('nudge');
  }

  const dropKeyboard = () => { if (!hoverCapable().matches) findInput.blur(); };

  function step(delta) {
    const reachable = names().filter(b => !searching() || b.classList.contains('hit'));
    if (!reachable.length) return null;
    if (!selected) return reachable.at(delta > 0 ? 0 : -1);
    return reachable[(reachable.indexOf(nameOf(selected)) + delta + reachable.length) % reachable.length];
  }

  function across(dir) {
    if (!selected) return names()[0];
    const mid = r => r.top + r.height / 2;
    const from = nameOf(selected).getBoundingClientRect();
    const beyond = names().map(b => ({ b, r: b.getBoundingClientRect() })).filter(({ r }) => (r.left - from.left) * dir > 1);
    if (!beyond.length) return null;
    const column = Math.min(...beyond.map(({ r }) => Math.abs(r.left - from.left)));
    return beyond.filter(({ r }) => Math.abs(r.left - from.left) < column + 1)
      .sort((x, y) => Math.abs(mid(x.r) - mid(from)) - Math.abs(mid(y.r) - mid(from)))[0].b;
  }

  function onFindKey(e) {
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      if (noMatch.textContent) return;
      if (selected) addShown();
      else { select(step(1).dataset.tool); dropKeyboard(); }
      return;
    }
    let to;
    if (e.key === 'ArrowDown') to = step(1);
    else if (e.key === 'ArrowUp') to = step(-1);
    // With text in the box these belong to its caret.
    else if (searching()) return;
    else if (e.key === 'ArrowRight') to = across(1);
    else if (e.key === 'ArrowLeft') to = across(-1);
    else if (e.key === 'Home') to = names()[0];
    else if (e.key === 'End') to = names().at(-1);
    else return;
    e.preventDefault();
    if (to) select(to.dataset.tool);
  }

  function mount() {
    bar = document.createElement('div');
    bar.id = 'tool-bar';
    bar.className = 'tool-bar-row';
    bar.setAttribute('role', 'group');
    bar.setAttribute('aria-label', 'Tools');
    bar.innerHTML = `${buildToolBarHTML([])}
      <div class="tool-index" role="dialog" aria-label="All tools" popover="manual">
        <div class="tool-index-find">
          ${buildClearableInputHTML('<input class="tool-index-input" type="text" role="combobox" aria-expanded="true" aria-controls="tool-index-list" aria-autocomplete="list" aria-label="Find a tool" placeholder="Find a tool" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false">', false)}
          <span role="status"></span>
          <button type="button" class="dialog-close-btn" tabindex="-1" aria-label="Close">✕</button>
        </div>
        <div class="tool-index-body">
          <div class="tool-index-list" id="tool-index-list" role="listbox" aria-label="Tools"></div>
          <div class="tool-info tool-detail" role="region" aria-label="About this tool"></div>
        </div>
      </div>`;
    document.getElementById('detail-panel').before(bar);

    openBtn   = bar.querySelector('.tool-bar-open');
    favorites = bar.querySelector('.tool-bar-favorites');
    panel     = bar.querySelector('.tool-index');
    findInput = panel.querySelector('input');
    noMatch   = panel.querySelector('[role="status"]');
    list      = panel.querySelector('.tool-index-list');
    detail    = panel.querySelector('.tool-detail');
    renderFavorites();
    // Unfolding or turning a phone changes the open card's form, and so its height.
    new ResizeObserver(reserveCardRoom).observe(detail);

    openBtn.addEventListener('click', () => (isMenuOpen(panel) ? closeMenus() : open()));
    favorites.addEventListener('click', e => {
      const b = e.target.closest('.tool-bar-favorite');
      if (b) add(b.dataset.tool);
    });
    favorites.addEventListener('mouseover', e => {
      if (e.target.closest('.tool-bar-favorite:not([aria-disabled="true"])')) ToolStack.showInsertCursor();
      else ToolStack.removeInsertCursor();
    });
    favorites.addEventListener('mouseleave', () => ToolStack.removeInsertCursor());

    findInput.addEventListener('input', applyFind);
    // An on-screen keyboard leaves room for the card or the names, not both.
    findInput.addEventListener('focus', () => { if (onPhone()) select(null); });
    panel.querySelector('.dialog-close-btn').addEventListener('click', closeMenus);
    findInput.addEventListener('keydown', onFindKey);
    // Keeps focus in the find box, where the arrow keys are read.
    list.addEventListener('mousedown', e => e.preventDefault());
    list.addEventListener('click', e => {
      const b = e.target.closest('.tool-name');
      if (!b) return;
      dropKeyboard();
      select(b.dataset.tool);
      if (getComputedStyle(detail).position === 'static') detail.scrollIntoView({ block: 'nearest' });
    });
    list.addEventListener('dblclick', e => {
      if (e.target.closest('.tool-name')) addShown();
    });
    list.addEventListener('pointerover', e => {
      const slug = e.target.closest('.tool-name')?.dataset.tool;
      if (slug && slug !== shown && e.pointerType === 'mouse' && !searching() && !detail.hidden) show(slug);
    });
    list.addEventListener('pointerleave', () => { if (selected && shown !== selected) show(selected); });

    detail.addEventListener('click', e => {
      if (e.target.closest('.tool-info-add')) { addShown(); return; }
      if (!e.target.closest('.tool-info-favorite')) return;
      toggleStar(shown);
      select(shown);
      detail.querySelector('.tool-info-favorite').focus({ preventScroll: true });
    });
  }

  return { mount, open, add, toggleStar, refresh };
})();
