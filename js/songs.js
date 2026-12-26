// The Songs tab on the carolers' page: a list of songs, then every song as text in one column that fits the
// phone (js/song-text.js, made from the songbook by tools/songs.py). The live page keeps running underneath.
import { el } from './ui.js';
import { SONG_TEXT } from './song-text.js';

const SONGS = [
  "Silent Night",
  "Go, Tell It On The Mountain",
  "Нині Радість Стала",
  "Feliz Navidad / Радій І Співай",
  "К Яслям Бедным Прибежали Пастухи",
  "God Rest Ye Merry Gentlemen",
  "Радуйся, Мир!",
  "We Are The Reason",
  "Ой, Зійшла, Зійшла",
  "Rejoice For Christ Is Born",
  "Да Это Тайна Для Меня",
  "When They Saw The Star",
  "Овечки, Коровки",
  "Вот Иду Сказал Он",
  "We Three Kings",
  "В Палестине Царь Родился",
  "O Holy Night",
  "We Wish You A Merry Christmas"
];
const TAB = 'carolroute.songs';
const $ = (id) => document.getElementById(id);

const jump = (node) => node.scrollIntoView({ block: 'start' });
const top = el('ol', { class: 'song-list', id: 'song-list' });
$('songs').append(top);

/** One line, never broken (fit() sizes the song for it); only a line that is all notes may wrap. Each chord stays over
    the letter it belongs to. */
function lineOf([indent, runs, chords]) {
  const letters = runs.flatMap(([text, style]) => [...text].map((c) => ({ c, style })));
  const over = new Map(chords);
  // A chord takes no room of its own unless the next one is so close that they would touch.
  const tight = new Set(chords.filter(([at, name], k) => chords[k + 1] && chords[k + 1][0] - at < name.length + 1).map(([at]) => at));
  const chordOf = (at) => el('span', { class: `sc${tight.has(at) ? ' sc-tight' : ''}`, 'aria-hidden': 'true' }, over.get(at));
  const p = el('p', { class: `sl${runs.every(([, style]) => style === 'n') ? ' sl-note' : ''}${indent ? ' sl-in' : ''}${chords.length ? ' sl-ch' : ''}` });
  let word = null, bit = null;
  letters.forEach(({ c, style }, i) => {
    if (c === ' ' && !over.has(i)) { word = bit = null; p.append(' '); return; }
    if (!word) p.append(word = el('span', { class: 'sw' }));
    if (!bit || over.has(i) || bit.style !== style) {
      const text = el('span', { class: style ? `s-${style}` : null });
      word.append(el('span', { class: 'sb' }, over.has(i) ? chordOf(i) : null, text));
      bit = { style, text };
    }
    bit.text.append(c);
  });
  for (const [i] of chords) if (i >= letters.length) p.append(' ', el('span', { class: 'sw' }, el('span', { class: 'sb' }, chordOf(i), '\u00a0')));
  p.normalize();
  return p;
}

SONGS.forEach((name, i) => {
  const page = el('section', { class: 'song' }, el('div', { class: 'song-head' }, el('h2', {}, `${i + 1}. ${name}`),
    el('button', { type: 'button', class: 'btn', onclick: () => jump($('live-tabs')) }, 'All songs')),
    el('div', { class: 'song-text' }, SONG_TEXT[i].map((l) => (l ? lineOf(l) : el('div', { class: 'sl-gap' })))));
  top.append(el('li', {}, el('button', { type: 'button', class: 'btn', onclick: () => jump(page) }, `${i + 1}. ${name}`)));
  $('songs').append(page);
});

/** Every song as large as its longest line allows on this screen, up to MAX_PX. Measured on the phone itself, so its own
    font and text size count too. */
const MAX_PX = 20;
function fit() {
  if ($('songs').hidden) return;
  let todo = [...document.querySelectorAll('.song-text')].map((box) => ({ box, px: MAX_PX }));
  for (const { box } of todo) box.classList.remove('song-wrap');
  // Letters do not shrink exactly evenly, so it measures again at the new size.
  for (let round = 0; round < 10 && todo.length; round++) {
    for (const t of todo) t.box.style.fontSize = `${t.px}px`;
    todo = todo.filter((t) => {
      const style = getComputedStyle(t.box), left = t.box.getBoundingClientRect().left + parseFloat(style.paddingLeft);
      const room = t.box.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      let need = 0;
      for (const n of t.box.querySelectorAll('.sl:not(.sl-note) .sw:last-of-type, .sl:not(.sl-note) .sc')) {
        const r = n.getBoundingClientRect();
        need = Math.max(need, r.right - left, n.classList.contains('sc') ? r.left + n.scrollWidth - left : 0);
      }
      if (room <= 0 || need <= room) return false;
      t.px = Math.floor((t.px * (room / need) - 0.1) * 10) / 10;
      return true;
    });
  }
  // A phone set to never show small letters keeps them bigger than asked: then lines wrap rather than run off the page.
  for (const { box } of todo) box.classList.add('song-wrap');
}
let wide = 0;
addEventListener('resize', () => { if (innerWidth !== wide) { wide = innerWidth; fit(); } }); // turned sideways: larger
if (document.fonts) document.fonts.ready.then(fit);

const VIEWS = ['now', 'songs', 'map'];
function show(view) {
  for (const v of VIEWS) $('tab-' + v).setAttribute('aria-pressed', String(v === view));
  document.body.classList.toggle('show-songs', view === 'songs');
  document.body.classList.toggle('show-map', view === 'map');
  $('songs').hidden = view !== 'songs';
  if (view === 'songs') fit();
  $('d-map').hidden = view !== 'map';
  try { sessionStorage.setItem(TAB, view === 'now' ? '' : view); } catch { /* not kept */ }
  dispatchEvent(new Event('carol-tab')); // js/display.js draws the map when its tab opens
}
$('tab-now').addEventListener('click', () => { show('now'); scrollTo(0, 0); });
$('tab-songs').addEventListener('click', () => show('songs'));
$('tab-map').addEventListener('click', () => { show('map'); scrollTo(0, 0); });
let was = '';
try { was = sessionStorage.getItem(TAB); } catch { /* none */ }
show(was === '1' ? 'songs' : VIEWS.includes(was) ? was : 'now'); // the same tab after the page reloads itself
