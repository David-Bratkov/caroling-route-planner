// The Songs tab on the carolers' page: a list of songs, then every song page as a picture (assets/songs).
// Pinch to zoom is the phone's own. The live page keeps running underneath.
import { el } from './ui.js';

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
const pic = (i) => `assets/songs/${String(i + 1).padStart(2, '0')}.webp`;

const jump = (node) => node.scrollIntoView({ block: 'start' });
const top = el('ol', { class: 'song-list', id: 'song-list' });
$('songs').append(top);
SONGS.forEach((name, i) => {
  const img = el('img', { src: pic(i), alt: `${name}: words and chords`, loading: i < 2 ? 'eager' : 'lazy', decoding: 'async' });
  const page = el('section', { class: 'song' }, el('div', { class: 'song-head' }, el('h2', {}, `${i + 1}. ${name}`),
    el('button', { type: 'button', class: 'btn', onclick: () => jump($('live-tabs')) }, 'All songs')), img);
  top.append(el('li', {}, el('button', { type: 'button', class: 'btn', onclick: () => { img.loading = 'eager'; jump(page); } }, `${i + 1}. ${name}`)));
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
