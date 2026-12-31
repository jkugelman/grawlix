'use strict';

// ─── Platform ───────────────────────────────────────────────────────────────

let _browser = null;
export function getBrowser() {
  if (_browser) return _browser;
  const ua = navigator.userAgent;
  const brands = navigator.userAgentData?.brands?.map(b => b.brand).join(' ') || '';
  if (/Firefox\//.test(ua))                                return _browser = { id: 'firefox', icon: 'icon-browser-firefox', name: 'Firefox' };
  if (/Edg\//.test(ua))                                    return _browser = { id: 'edge',    icon: 'icon-browser-edge',    name: 'Edge' };
  if (/Safari\//.test(ua) && !/Chrom(e|ium)\//.test(ua))   return _browser = { id: 'safari',  icon: 'icon-browser-safari',  name: 'Safari' };
  const fork = /\b(Brave|OPR|Vivaldi)\b/.test(ua) || /\b(Brave|Opera|Vivaldi|Arc)\b/.test(brands);
  if (!fork && /Chrome\//.test(ua) && (!brands || /Google Chrome/.test(brands)))
    return _browser = { id: 'chrome', icon: 'icon-browser-chrome', name: 'Chrome' };
  return _browser = { id: 'other', icon: 'icon-globe', name: 'your browser' };
}

// An iPhone reports a fine, hovering pointer when one is paired, or in the Simulator.
export const isMobile = () =>
  navigator.userAgentData?.mobile
  ?? (/iPhone/.test(navigator.userAgent) || !window.matchMedia('(any-pointer: fine) and (any-hover: hover)').matches);

let _hoverCapable = null;
export function hoverCapable() { return _hoverCapable ??= window.matchMedia('(hover: hover)'); }

export const isMac = () => /mac|iphone|ipad/i.test(navigator.userAgentData?.platform ?? navigator.platform);

// Cmd on Apple, Ctrl elsewhere — never both, or macOS text fields lose their
// Ctrl+F/Ctrl+K cursor bindings.
export const hasShortcutMod = e => isMac() ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
