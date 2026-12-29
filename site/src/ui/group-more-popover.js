'use strict';

// ─── +N more popover ───────────────────────────────────────────────────────────

import { positionPopover } from './components.js';
import { fetchWorkerGroupChains, lastCompletedRunId } from './pipeline-worker.js';
import { EntryPanel } from './entry-panel.js';
import { buildGroupChainHTML } from './entry-row.js';
import { chainThemeRow } from '../engine/theme-rows.js';
import { paintRate, clickRate } from './rating.js';

export const GroupMorePopover = (() => {
  const POPOVER_CHUNK = 200;
  let el = null;
  let anchor = null;
  let group = null;       // the group whose chains this lists: { key, _count, chains: the shipped window }
  let scroller = null;
  let runId = null;       // the result run this popover's chains belong to; a fetch reply for a different run is dropped
  // Keyed by ABSOLUTE chain index — not a dense per-window array — so the
  // atom-edit click handler resolves data-chain (also absolute) to the right chain
  // no matter which window supplied it; a per-window remap would edit a wrong atom.
  let chainCache = null;
  let rendered = 0;       // count of absolute indices already laid out (resident + skeleton)
  let fetchSeq = 0;
  let sentinel = null;
  let io = null;
  let findTarget = null;   // { member, ranges } a find is revealing; painted once its chain lands

  function mount() {
    el = document.createElement('div');
    el.className = 'group-popover';
    el.hidden = true;
    document.body.appendChild(el);

    el.addEventListener('click', e => {
      const rateBtn = e.target.closest('.rate button');
      if (rateBtn) { clickRate(rateBtn, ratedRow(rateBtn), e.target); return; }
      const target = e.target.closest('.atom-score, .atom-entry');
      if (!target || target.classList.contains('atom-noedit')) return;
      const chainEl = target.closest('.group-chain');
      const atomEl = target.closest('.atom');
      if (!chainEl || !atomEl) return;
      const atom = chainCache?.get(parseInt(chainEl.dataset.chain, 10))
                    ?.atoms[parseInt(atomEl.dataset.atom, 10)];
      if (!atom) return;
      const field = target.classList.contains('atom-score') ? 'score' : null;
      EntryPanel.open(atom.wlEntry, null, scroller, field);
    });
  }

  const ratedRow = btn => chainThemeRow(chainCache.get(Number(btn.closest('.group-chain').dataset.chain)));

  function refreshRatings() {
    for (const buttons of el.querySelectorAll('.rate')) paintRate(buttons, ratedRow(buttons));
  }

  function close() {
    if (el.hidden) return;
    el.hidden = true;
    anchor = group = scroller = chainCache = null;
    runId = null;
    rendered = 0;
    findTarget = null;
    fetchSeq++;   // invalidate any in-flight fetch's fill so a late reply is a no-op
    if (io) { io.disconnect(); io = null; }
    sentinel = null;
    document.removeEventListener('keydown', onKey, true);
    document.removeEventListener('mousedown', onOutside, true);
  }
  function onKey(e) { if (e.key === 'Escape') close(); }
  // A chip re-click is routed through toggle, so don't double-dismiss it here.
  // mousedown, not pointerdown, so a touch-drag that scrolls the table leaves
  // this open.
  function onOutside(e) {
    if (el.contains(e.target)) return;
    if (e.target.closest('.group-more, #rate-popup, .choice-menu')) return;
    close();
  }

  function chainOrSkeletonHTML(i) {
    const chain = chainCache.get(i);
    return chain
      ? buildGroupChainHTML(chain, i)
      : `<div class="group-chain skeleton" data-chain="${i}"><span class="skeleton-bar"></span></div>`;
  }

  function renderChunk() {
    const total = group._count;
    const end = Math.min(total, rendered + POPOVER_CHUNK);
    if (end <= rendered) return;
    const html = [];
    for (let i = rendered; i < end; i++) html.push(chainOrSkeletonHTML(i));
    sentinel.insertAdjacentHTML('beforebegin', html.join(''));

    // One span fetch covers the chunk's non-resident tail: cached indices form a
    // prefix (shipped chains 0..k-1 plus in-order fetched windows), so the first
    // uncached index begins a contiguous run to `end` with no gap left behind.
    let fetchLo = rendered;
    while (fetchLo < end && chainCache.has(fetchLo)) fetchLo++;
    rendered = end;
    refreshRatings();
    if (fetchLo < end) fetchWindow(fetchLo, end);

    if (rendered >= total) {
      io?.disconnect();
      io = null;
      sentinel.remove();
      sentinel = null;
    }
  }

  function fetchWindow(lo, hi) {
    const seq = ++fetchSeq;
    const groupKey = group.key;
    const forRunId = runId;
    fetchWorkerGroupChains(forRunId, groupKey, lo, hi).then(reply => {
      if (seq !== fetchSeq || el.hidden || runId !== forRunId || !reply) return;
      for (let k = 0; k < reply.chains.length; k++) {
        const abs = reply.start + k;
        chainCache.set(abs, reply.chains[k]);
        const skel = el.querySelector(`.group-chain.skeleton[data-chain="${abs}"]`);
        if (skel) skel.outerHTML = buildGroupChainHTML(reply.chains[k], abs);
      }
      refreshRatings();
      paintFindTarget();
    });
  }

  // A member past the shipped window renders as a skeleton first, so paintFindTarget also
  // re-runs from the fetch reply — without that, a hit past it never lights.
  function revealMember(nextGroup, anchorEl, nextScroller, targetMember, findRanges) {
    if (anchor !== anchorEl) toggle(nextGroup, anchorEl, nextScroller);
    else clearFindMarks();
    while (rendered <= targetMember && rendered < group._count) renderChunk();
    findTarget = { member: targetMember, ranges: findRanges };
    paintFindTarget();
  }

  function paintFindTarget() {
    if (!findTarget) return;
    const i = findTarget.member;
    const chain = chainCache.get(i);
    const node = el.querySelector(`.group-chain[data-chain="${i}"]`);
    if (!chain || !node) return;
    node.outerHTML = buildGroupChainHTML(chain, i, findTarget.ranges);
    refreshRatings();
    el.querySelector(`.group-chain[data-chain="${i}"]`)?.scrollIntoView({ block: 'center' });
    findTarget = null;
  }

  function clearFindMarks() {
    el.querySelectorAll('.group-chain').forEach(node => {
      if (!node.querySelector('.find-hit')) return;
      const i = parseInt(node.dataset.chain, 10);
      const chain = chainCache.get(i);
      if (chain) node.outerHTML = buildGroupChainHTML(chain, i);
    });
    refreshRatings();
  }

  function toggle(nextGroup, anchorEl, nextScroller) {
    if (anchor === anchorEl) { close(); return; }
    close();
    el.hidden = false;
    group = nextGroup;
    scroller = nextScroller;
    runId = lastCompletedRunId();
    chainCache = new Map();
    nextGroup.chains.forEach((c, i) => chainCache.set(i, c));   // shipped chains seed indices 0..k-1
    el.innerHTML = '';
    sentinel = document.createElement('span');
    sentinel.className = 'group-popover-sentinel';
    el.appendChild(sentinel);
    rendered = 0;
    renderChunk();
    anchor = anchorEl;
    el.style.removeProperty('--popover-room');
    positionPopover(el, anchorEl, { placement: 'below', offset: 4, align: 'right' });
    if (sentinel) {
      io = new IntersectionObserver(entries => {
        if (entries.some(e => e.isIntersecting)) renderChunk();
      }, { root: el, rootMargin: '200px' });
      io.observe(sentinel);
    }
    document.addEventListener('keydown', onKey, true);
    document.addEventListener('mousedown', onOutside, true);
  }
  return { mount, toggle, close, revealMember, refreshRatings };
})();
