// Dark/light toggle shared by every page. Dark is the default (caroling happens at night).
// The choice is remembered on this phone. An inline script in each page's <head> applies it
// before first paint; this module adds the button and keeps the browser chrome colour in step.
const KEY = 'carol-theme';
const MOON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/></svg>';
const SUN = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="4.5"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>';

export function getTheme() {
  try { return localStorage.getItem(KEY) === 'light' ? 'light' : 'dark'; } catch { return 'dark'; }
}

function apply(theme) {
  const root = document.documentElement;
  root.dataset.theme = theme;
  const tc = document.querySelector('meta[name="theme-color"]');
  if (tc) tc.content = theme === 'light' ? '#f7f1e3' : '#0d2620';
  for (const b of document.querySelectorAll('.theme-toggle')) {
    const toLight = theme === 'dark';
    b.innerHTML = toLight ? SUN : MOON;
    b.setAttribute('aria-label', toLight ? 'Switch to light mode' : 'Switch to dark mode');
    b.title = b.getAttribute('aria-label');
  }
}

export function setTheme(theme) {
  try { localStorage.setItem(KEY, theme); } catch { /* private mode: still switch for this visit */ }
  apply(theme);
}

function mount() {
  if (document.querySelector('.theme-toggle')) return apply(getTheme());
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'theme-toggle';
  btn.addEventListener('click', () => setTheme(document.documentElement.dataset.theme === 'light' ? 'dark' : 'light'));
  const header = document.querySelector('[data-theme-spot]') || document.querySelector('.site-header');
  if (header) header.appendChild(btn); else { btn.classList.add('floating'); document.body.appendChild(btn); }
  apply(getTheme());
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount); else mount();
