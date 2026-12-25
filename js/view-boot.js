// Runs first in /viewer (serve.py), the planner as David's host page shows it: only to look at.
// This page gets a memory of its own instead of this device's storage, no location, no live
// channel, and no taps except moving the map. The page's security policy blocks the rest.
(() => {
  const box = (seed) => {
    const m = new Map(seed);
    return { getItem: (k) => m.get(String(k)) ?? null, setItem: (k, v) => { m.set(String(k), String(v)); }, removeItem: (k) => { m.delete(String(k)); }, clear: () => m.clear(), key: (i) => [...m.keys()][i] ?? null, get length() { return m.size; } };
  };
  const theme = document.documentElement.dataset.theme || (() => { try { return localStorage.getItem('carol-theme'); } catch { return null; } })() || 'dark';
  Object.defineProperty(window, 'localStorage', { value: box([['carol-theme', theme]]) });
  Object.defineProperty(window, 'sessionStorage', { value: box() });
  if (localStorage.length !== 1) throw new Error('This browser cannot open the view safely.');
  window.WebSocket = class { constructor() { throw new Error('view only'); } };
  try { Object.defineProperty(navigator, 'geolocation', { value: undefined }); } catch { /* the run screen never asks for it here */ }
  const real = Date.now.bind(Date);
  Date.now = () => real() + (window.CAROL_VIEW.offset || 0); // replays run on the time they happened
  window.CAROL_VIEW = {}; // js/app.js puts show() here
  const free = (e) => e.target.closest && e.target.closest('.leaflet-container, #map-all') && !e.target.closest('a[href^="http"]');
  for (const type of ['click', 'submit', 'pointerdown', 'mousedown', 'touchstart', 'keydown', 'input', 'change', 'paste', 'drop', 'dragover']) {
    window.addEventListener(type, (e) => {
      if (free(e) || (type === 'keydown' && e.key === 'Tab')) return;
      e.stopImmediatePropagation();
      if (type !== 'touchstart' && type !== 'pointerdown') e.preventDefault();
    }, { capture: true, passive: type === 'touchstart' });
  }
})();
