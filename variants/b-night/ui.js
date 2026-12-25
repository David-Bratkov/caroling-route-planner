// Night shift variant: visual-only helpers. Never touches app state.
// "Dim" lowers screen glare on the Go view for standing outside in the dark.
const KEY = 'carolroute.variant.b-night.dim';
const root = document.documentElement;
const btn = document.getElementById('dim-toggle');

function apply(on) {
  if (on) root.dataset.dim = '';
  else delete root.dataset.dim;
  if (btn) {
    btn.setAttribute('aria-pressed', String(on));
    btn.querySelector('span').textContent = on ? 'Dimmed' : 'Dim';
  }
}

let on = false;
try { on = localStorage.getItem(KEY) === '1'; } catch { on = false; }
apply(on);

if (btn) {
  btn.addEventListener('click', () => {
    on = !on;
    apply(on);
    try { localStorage.setItem(KEY, on ? '1' : '0'); } catch { /* private mode */ }
  });
}
