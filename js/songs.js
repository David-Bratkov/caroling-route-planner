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

/** One line. Words wrap whole, and each chord stays over the letter it belongs to. */
function lineOf([indent, runs, chords]) {
  const letters = runs.flatMap(([text, style]) => [...text].map((c) => ({ c, style })));
  const over = new Map(chords);
  // A chord takes no room of its own unless the next one is so close that they would touch.
  const tight = new Set(chords.filter(([at, name], k) => chords[k + 1] && chords[k + 1][0] - at < name.length + 1).map(([at]) => at));
  const chordOf = (at) => el('span', { class: `sc${tight.has(at) ? ' sc-tight' : ''}`, 'aria-hidden': 'true' }, over.get(at));
  const p = el('p', { class: `sl${indent ? ' sl-in' : ''}${chords.length ? ' sl-ch' : ''}` });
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

const VIEWS = ['now', 'songs', 'map'];
function show(view) {
  for (const v of VIEWS) $('tab-' + v).setAttribute('aria-pressed', String(v === view));
  document.body.classList.toggle('show-songs', view === 'songs');
  document.body.classList.toggle('show-map', view === 'map');
  $('songs').hidden = view !== 'songs';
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
