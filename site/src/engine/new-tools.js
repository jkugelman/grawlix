'use strict';

export function lootRowSizes(count, fit) {
  if (count <= 0) return [];
  const rows = Math.ceil(count / fit);
  const base = Math.floor(count / rows);
  const extra = count % rows;
  return Array.from({ length: rows }, (_, r) => base + (r < extra ? 1 : 0));
}

export function isRecentRelease(released, now = new Date()) {
  if (!released) return false;
  const [year, month, day] = released.split('-').map(Number);
  return now < new Date(year, month, day);   // Date months count from 0, so this is a month later
}

export function unseenToolSlugs(allSlugs, seenSlugs) {
  const seen = new Set(seenSlugs);
  return allSlugs.filter(slug => !seen.has(slug));
}
