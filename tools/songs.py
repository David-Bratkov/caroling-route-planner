#!/usr/bin/env python3
"""Songbook PDF -> js/song-text.js: every song as one column of text, each chord tied to the letter it stands over.
usage: songs.py songbook.pdf js/song-text.js   (needs pymupdf)
A song is a list of lines. null: an empty line. Else [indent 0|1, [[text, style], ...], [[position, chord], ...]];
style '' plain, 'b' bold (chorus), 'n' a note such as (GUYS) or (X2)."""
import json, re, sys
import pymupdf

FIRST, COUNT = 3, 18              # pages 4 to 21 are songs 1 to 18
COLUMNS = {2, 8, 12, 16}          # printed in two columns
BESIDE = {16}                     # the right part belongs beside the chorus, not after the whole left column
CHORD = re.compile(r'^\(?[A-G][#b]?(m|maj|min|dim|aug|sus|add)?\d*(/[A-G][#b]?)?\)?$')

LATIN = str.maketrans('АВСЕ', 'ABCE')   # some chords were typed with Cyrillic letters that look the same

# Chords David corrected (2026-12-25): [chord] stands before its letter. Only lines that have chords in the PDF, in order.
FIXES = {
    1: """1. [A]Silent night, holy night,
[E]All is calm, [A]all is bright
[D]Round yon virgin [A]mother and child!
[D]Holy Infant so [A]tender and mild,
[E]Sleep in heavenly [A]peace,
[A]Sleep in [E]heavenly [A]peace.""",
    3: """1. [Em]Нині радість [B]ста[Em]ла
[G]Яка не [D]бува[G]ла
Над вер[D]тепом зоря [Em]ясна
Сві[Am]тові за[B]ся[Em]ла.
Над вер[D]тепом зоря [Em]ясна Сві[Am]тові за[B]ся[Em]ла.
3. [Em]Ангели спі[B]ва[Em]ють,
[G]Христа ве[D]лича[G]ють
Всім на[D]родам цю чу[Em]дову
Но[Am]вину зві[B]ща[Em]ють.
Всім на[D]родам цю чу[Em]дову но[Am]вину зві[B]ща[Em]ють.""",
    4: """1. [G]Feliz [C]Navi[D]dad, [G]Feliz [Em]Navidad
[C]Feliz Navidad, [D]Próspero año y fe[G]licidad (X2)
[G]We wanna wish you a [C]merry [D]Christmas
We wanna wish you [G]a merry [Em]Christmas
We wanna wish you a [C]merry Christmas
From the [D]bottom of our [G]hearts (X2)""",
    7: """1. [C]Радуйся, мир! [G]Господь [C]грядет.
[F]Земля, [G]ликуй пред [C]Ним!
[C]Прими скорей Царя царей
(GUYS) [C]И пойте новый гимн
(GIRLS) [G]И пойте новый гимн
(EVERYONE) И [C]пойте, [F]пойте [G]новый [C]гимн.""",
    16: """1. В Палест[F]ине Царь родился в те дал[Dm]екие года,
Бог на з[Gm]емлю к нам явился и зажгл[C]ась Его звезда,
Пастух[F]ов, стада пасущих, свет вел[Dm]икий осиял,
И тогд[Gm]а, идя к пещере, каждый Б[C]ога прославлял
Гори звезд[F]а, всегда гор[Bb]и,
И светом н[C]овым озар[F]и,
Все, кто блужд[F]ает в темнот[Bb]е,
Пусть весть усл[C]ышат о Христ[F]е
Гори звезд[G]а, всегда гор[C]и,
И светом н[D]овым озар[G]и,
Все, кто блужд[G]ает в темнот[C]е,
Пусть весть усл[D]ышат о Христ[G]е
3. Много зв[G]езд на небе светит, только св[Em]етит всех сильней,
Та, что вр[Am]емя возвестила Рождеств[D]а Царя Царей,
И когд[G]а печаль на сердце, подним[Em]и глаза туда,
Где си[Am]яет вечным светом Вифле[D]емская звезда""",
    17: """1. [A]O holy night, the [D]stars are brightly [A]shining;
It is the [A]night of the [E]dear Savior’s [A]birth.
[A]Long lay the world in [D]sin and error [A]pining,
Till He ap[C#m]peared and the [G#]soul felt its [C#m]worth.
A [E]thrill of hope, the [A]weary world rejoices,
For [E]yonder breaks a [A]new and glorious morn!
[F#m]Fall on your [C#m]knees! O [Bm]hear the angel [F#m]voices!
O [A]nig[E]ht d[A]ivi[D]ne! O [A]night when [E]Christ was [A]born!
O [E]night [A]divi[D]ne! O [A]nigh[E]t, O night [A]divine!""",
}

def fix(song, n):
    if n == 3:                                        # one key throughout: no B7 to lead into the next one
        k = next(i for i, l in enumerate(song) if l and l[1] == [['B7', 'n']]); del song[k:k + 2]
    todo = FIXES.get(n, '').splitlines()
    for line in song:
        if not line or not line[2] or not todo: continue
        parts = re.split(r'\[([^\]]+)\]', todo.pop(0))
        if ''.join(parts[::2]) != ''.join(t for t, _ in line[1]): sys.exit(f'song {n}: {"".join(parts[::2])} is not {"".join(t for t, _ in line[1])}')
        line[2] = [[sum(map(len, parts[:i:2])), parts[i]] for i in range(1, len(parts), 2)]
    if todo: sys.exit(f'song {n}: no line for {todo[0]}')

def rows(page):
    out = []
    for b in page.get_text('rawdict')['blocks']:
        for l in b.get('lines', []):
            chars = []
            for s in l['spans']:
                red = (s['color'] >> 16) > 60
                bold = 'Bold' in s['font']
                chars += [(c['c'], c['bbox'][0], c['bbox'][2], 'n' if red else 'b' if bold else '', red, s['size']) for c in s['chars']]
            if chars and l['bbox'][1] < 725: out.append([l['bbox'][1], l['bbox'][0], chars])
    return out

def join(rs):
    """Pieces printed on the same height are one line."""
    rs.sort(key=lambda r: (round(r[0]), r[1])); out = []
    for r in rs:
        if out and abs(out[-1][0] - r[0]) < 3: out[-1][2] += [(' ', out[-1][2][-1][2], r[1], '', False, 12)] + r[2]
        else: out.append([r[0], r[1], list(r[2])])
    return out

def song(page, n):
    rs = rows(page)
    title = [r for r in rs if any(c[5] > 15 and c[0].strip() for c in r[2])]
    rs = [r for r in rs if r not in title and not (r[1] > 500 and r[0] > 700)]
    if n in COLUMNS:
        left, right = join([r for r in rs if r[1] < 300]), join([r for r in rs if r[1] >= 300])
        right = [r for r in right if text(r).strip()] if n in BESIDE else right
        if n in BESIDE:
            end = max(r[0] for r in right); k = next(i for i, r in enumerate(left) if r[0] > end + 3)
            rs = left[:k] + [None] + right + [None] + left[k:]
        else: rs = left + [None] + right
    else: rs = join(rs)
    margin = lambda side: min([next(c[1] for c in r[2] if c[0].strip()) for r in rs if r and text(r).strip() and not chords(r) and (r[1] >= 300) == side] or [0])
    base = {False: margin(False), True: 311 if n in BESIDE else margin(True)}
    two = n in COLUMNS
    out, wait = [], None
    for r in rs:
        if not r or not text(r).strip():
            if wait: out.append([0, [[' '.join(c for _, c in wait), 'n']], []]); wait = None
            if out and out[-1] is not None: out.append(None)
            continue
        ch = chords(r)
        if ch:
            if wait: out.append([0, [[' '.join(c for _, c in wait), 'n']], []])
            wait = ch; continue
        chars = r[2]
        while not chars[0][0].strip(): chars.pop(0)
        while not chars[-1][0].strip(): chars.pop()
        keep = []                                     # wide gaps become one space
        for c in chars:
            if not c[0].strip() and keep and not keep[-1][0].strip(): keep[-1] = (' ', keep[-1][1], c[2], *keep[-1][3:]); continue
            keep.append((' ', *c[1:]) if not c[0].strip() else c)
        runs = []
        for c in keep:
            if runs and (runs[-1][1] == c[3] or not c[0].strip()): runs[-1][0] += c[0]
            else: runs.append([c[0], c[3]])
        at = []
        for x, name in wait or []:
            i = next((i for i, c in enumerate(keep) if c[2] > x + 1), len(keep))
            if i < len(keep) and not keep[i][0].strip(): i += 1
            if at and at[-1][0] >= i and i < len(keep): i = min(len(keep), at[-1][0] + 1)
            at.append([i, name])
        wait = None
        for x in runs: x[0] = x[0].replace('↑ ', '↑\u00a0')
        out.append([1 if keep[0][1] - base[two and r[1] >= 300] > 24 else 0, runs, at])
    if wait: out.append([0, [[' '.join(c for _, c in wait), 'n']], []])
    while out and out[-1] is None: out.pop()
    while out and out[0] is None: out.pop(0)
    return out

def text(r): return ''.join(c[0] for c in r[2])
def chords(r):
    """[(x, name)] when the line has only chords, else None. "(X2)", "↑ D7" and labels are not chords."""
    out = [(r[2][m.start()][1], m.group().translate(LATIN)) for m in re.finditer(r'\S+', text(r))]
    return out if out and all(CHORD.match(n) for _, n in out) and any(c[4] for c in r[2]) else None

if __name__ == '__main__':
    d = pymupdf.open(sys.argv[1])
    songs = [song(d[FIRST + i], i + 1) for i in range(COUNT)]
    # nothing may be lost: the same letters as on the page, titles and page numbers aside
    for i, s in enumerate(songs):
        page = sorted(c[0].translate(LATIN) for r in rows(d[FIRST + i]) if not any(c[5] > 15 and c[0].strip() for c in r[2]) and not (r[1] > 500 and r[0] > 700) for c in r[2] if c[0].strip())
        mine = sorted(c.translate(LATIN) for l in s if l for c in ''.join(t for t, _ in l[1]) + ''.join(n for _, n in l[2]) if c.strip())
        print(i + 1, 'lines', len(s), 'chords', sum(len(l[2]) for l in s if l), 'SAME' if page == mine else 'DIFFERENT %d %d' % (len(page), len(mine)))
    for i, s in enumerate(songs): fix(s, i + 1)
    with open(sys.argv[2], 'w') as f:
        f.write('// Made by tools/songs.py from the songbook PDF. Do not edit by hand.\nexport const SONG_TEXT = [\n')
        for s in songs: f.write(json.dumps(s, ensure_ascii=False, separators=(',', ':')) + ',\n')
        f.write('];\n')
