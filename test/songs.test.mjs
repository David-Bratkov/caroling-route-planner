// The songs as text (js/song-text.js, made by tools/songs.py).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SONG_TEXT } from '../js/song-text.js';

test('one text for every song in the list, with every chord over a letter of its line', () => {
  const src = readFileSync(new URL('../js/songs.js', import.meta.url), 'utf8');
  const names = JSON.parse(/const SONGS = (\[[^\]]+\])/.exec(src)[1]);
  assert.equal(SONG_TEXT.length, names.length);
  for (const [k, song] of SONG_TEXT.entries()) {
    assert.ok(song.filter(Boolean).length > 8, names[k]);
    for (const line of song.filter(Boolean)) {
      const text = line[1].map(([t]) => t).join('');
      assert.ok(text.trim(), names[k]);
      let last = -1;
      for (const [at, name] of line[2]) {
        assert.ok(at > last || at >= text.length, `${names[k]}: ${text}`);
        assert.ok(at >= text.length || text[at] !== ' ', `${names[k]}: ${text}`);
        assert.match(name, /^\(?[A-G]/);
        last = at;
      }
    }
  }
});
