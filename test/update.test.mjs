// live/update.sh, the church host's updater, with a real git repo and stand-ins for docker and wget.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const DOCKER = `#!/bin/sh
D=$FAKE; echo "$*" >> $D/calls
last() { for x; do :; done; echo "$x"; }
case "$1 $2" in
  "inspect -f") [ -s $D/running ] && echo "running carol-route:$(cat $D/running)" ;;
  "image inspect") [ -f "$D/images/\${3#carol-route:}" ] ;;
  "image ls") for f in $(tac $D/built); do [ -f $D/images/$f ] && echo $f; done ;;
  "image rm") rm "$D/images/\${3#carol-route:}" ;;
  "info -f") echo / ;;
  "rm -f") rm -f $D/test ;;
  "run -d") x=$(last "$@"); x=\${x#carol-route:}; [ "$(cat $D/images/$x)" != nostart ] && echo $x > $D/test ;;
  "compose build") sleep "$(cat $D/slow 2>/dev/null || echo 0)"; k=$(cat $D/kind/$COMMIT 2>/dev/null || echo good); [ $k != nobuild ] && echo $k > $D/images/$COMMIT && echo $COMMIT >> $D/built ;;
  "compose up") [ -f $D/crash ] && { rm $D/crash; kill -9 $(cat $D/pid); }; x=$(sed -n s/^COMMIT=//p .env); [ -f $D/images/$x ] && echo $x > $D/running ;;
  "port carol-route") echo 10.10.10.21:8091 ;;
  "exec carol-route") [ -f $D/run ] && cat $D/run ;;
  *) echo "unexpected: $*" >> $D/unexpected; exit 1 ;;
esac`;
const WGET = `#!/bin/sh
D=$FAKE; for u; do :; done
case $u in http://127.0.0.1:18091/*) at=test ;; http://10.10.10.21:8091/*) at=running ;; *) exit 1 ;; esac
[ -s $D/$at ] || exit 1
sha=$(cat $D/$at); k=$(cat $D/images/$sha); p=/\${u#http://*/}
[ $k = bad ] && exit 1
[ $k = badlater ] && [ $at = running ] && exit 1
[ $p = /live/health ] && { [ $k = liar ] && sha=0; [ $k = old ] && echo '{"ok":true}' || echo "{\\"ok\\":true,\\"commit\\":\\"$sha\\"}"; exit; }
case $p in /|/display.html|/go.html|/lead.html|/signup.html|/js/app.js) c="200 OK" ;; *) c="404 Not Found"; [ $k = leaky ] && [ $p = /serve.py ] && c="200 OK" ;; esac
echo "  HTTP/1.1 $c" >&2; [ "$c" = "200 OK" ]`;

let count = 0;
function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'carol-update-')), host = join(dir, 'host'), repo = join(dir, 'repo'), bin = join(dir, 'bin'), fake = join(dir, 'fake');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const d of [host, repo, bin, join(fake, 'images'), join(fake, 'kind')]) mkdirSync(d, { recursive: true });
  for (const [f, x] of [['docker', DOCKER], ['wget', WGET]]) { writeFileSync(join(bin, f), x); chmodSync(join(bin, f), 0o755); }
  cpSync(new URL('../live/update.sh', import.meta.url).pathname, join(host, 'update.sh'));
  const env = { PATH: `${bin}:${process.env.PATH}`, HOME: dir, FAKE: fake, WAIT: '0', RETRY: '0', NEED_KB: '1', GIT_CONFIG_GLOBAL: join(dir, 'gitconfig') };
  writeFileSync(env.GIT_CONFIG_GLOBAL, `[user]\nname = t\nemail = t@example.org\n[url "${repo}"]\ninsteadOf = https://github.com/David-Bratkov/caroling-route-planner.git\n`);
  const git = (...a) => execFileSync('git', ['-C', repo, ...a], { env, encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main');
  const h = {
    host, repo, bin, fake, env, git,
    set: (f, x) => writeFileSync(join(fake, f), x),
    commit(kind = 'good', branch = 'release') { git('commit', '-q', '--allow-empty', '-m', 'x' + ++count); const c = git('rev-parse', 'HEAD'); git('update-ref', 'refs/heads/' + branch, c); h.set('kind/' + c, kind); return c; },
    run: (args = [], more = {}) => new Promise((ok) => { const p = spawn(process.env.TEST_SH || 'sh', [join(host, 'update.sh'), ...args], { env: { ...env, ...more }, stdio: 'ignore' }); h.set('pid', String(p.pid)); p.on('close', (code) => ok(code)); }),
    running: () => readFileSync(join(fake, 'running'), 'utf8').trim(),
    envFile: () => readFileSync(join(host, '.env'), 'utf8'),
    images: () => readdirSync(join(fake, 'images')),
    log: () => { try { return readFileSync(join(host, 'update', 'log'), 'utf8'); } catch { return ''; } },
    calls: () => { try { return readFileSync(join(fake, 'calls'), 'utf8'); } catch { return ''; } },
  };
  h.first = h.commit();
  h.set('images/' + h.first, 'good');
  h.set('built', 'latest\n' + h.first + '\n'); // oldest first
  h.set('running', h.first);
  h.set('run', 'no\n');
  writeFileSync(join(host, '.env'), `COMMIT=${h.first}\nPAGES=on\n`);
  t.after(() => assert.ok(!existsSync(join(fake, 'unexpected')), 'an unexpected docker command'));
  return h;
}

test('a released commit is built, tested, swapped in, and then left alone', async (t) => {
  const h = setup(t);
  assert.equal(await h.run(), 0);
  assert.doesNotMatch(h.calls(), /build|compose/);
  const next = h.commit();
  assert.equal(await h.run(), 0);
  assert.equal(h.running(), next);
  assert.equal(h.envFile(), `PAGES=on\nCOMMIT=${next}\n`);
  assert.match(h.calls(), new RegExp(`run -d --name carol-route-check .*127\\.0\\.0\\.1:18091:8091 carol-route:${next}`));
  assert.ok(!existsSync(join(h.fake, 'test')), 'the test container is gone');
  const n = h.calls().match(/compose build/g).length;
  await h.run();
  assert.equal(h.calls().match(/compose build/g).length, n);
});

for (const [kind, why] of [['nostart', /does not start/], ['bad', /no health/], ['liar', /no health/], ['leaky', /serve\.py is not 404/]]) {
  test(`a bad version (${kind}) never replaces the running one and is not tried again`, async (t) => {
    const h = setup(t);
    h.commit(kind);
    assert.equal(await h.run(), 1);
    assert.equal(h.running(), h.first);
    assert.match(h.log(), why);
    assert.doesNotMatch(h.calls(), /compose up/);
    const n = h.calls().match(/compose build/g).length;
    await h.run(); await h.run();
    assert.equal(h.calls().match(/compose build/g).length, n);
    const fix = h.commit();
    await h.run();
    assert.equal(h.running(), fix);
  });
}

test('a build that fails is tried 3 times, minutes apart, then never again', async (t) => {
  const h = setup(t);
  const next = h.commit('nobuild');
  const builds = () => h.calls().match(/compose build/g).length;
  assert.equal(await h.run(), 1);
  for (let i = 0; i < 3; i++) await h.run([], { RETRY: '300' });
  assert.equal(builds(), 1, 'waits between tries');
  for (let i = 0; i < 4; i++) await h.run();
  assert.equal(builds(), 3);
  assert.match(h.log(), /FAILED .* the build, 3 times/);
  const later = h.commit('nobuild');
  await h.run();
  h.set('kind/' + later, 'good');
  assert.equal(await h.run(), 0);
  assert.equal(h.running(), later);
});

test('unhealthy only after the swap: back to the previous one, once', async (t) => {
  const h = setup(t);
  const bad = h.commit('badlater');
  assert.equal(await h.run(), 1);
  assert.equal(h.running(), h.first);
  assert.match(h.envFile(), new RegExp('COMMIT=' + h.first));
  assert.match(h.log(), /FAILED .* after the swap[\s\S]*back on/);
  const n = h.calls().match(/compose up/g).length;
  await h.run();
  assert.equal(h.calls().match(/compose up/g).length, n);
  assert.equal(readFileSync(join(h.host, 'update', 'failed'), 'utf8').trim(), bad);
});

test('a run, or no clear answer about one, makes it wait; also when the run starts during the build', async (t) => {
  const h = setup(t);
  const next = h.commit();
  for (const x of ['yes\n', '', 'maybe', 'no way']) { h.set('run', x); assert.equal(await h.run(), 1); }
  rmSync(join(h.fake, 'run'));
  assert.equal(await h.run(), 1);
  assert.doesNotMatch(h.calls(), /compose build/);
  assert.equal(h.log().match(/waits/g).length, 1, 'said once');
  h.set('run', 'no'); h.set('slow', '1');
  const p = h.run();
  await new Promise((r) => setTimeout(r, 500));
  h.set('run', 'yes');
  assert.equal(await p, 1);
  assert.equal(h.running(), h.first);
  h.set('run', 'no');
  assert.equal(await h.run(), 0);
  assert.equal(h.running(), next);
  assert.equal(h.calls().match(/compose build/g).length, 1);
});

test('GitHub down, a strange answer, no release branch, an unrelated commit: nothing changes', async (t) => {
  const h = setup(t);
  const next = h.commit();
  const real = readFileSync(h.env.GIT_CONFIG_GLOBAL, 'utf8');
  writeFileSync(h.env.GIT_CONFIG_GLOBAL, real.replace(h.repo, h.repo + '-gone'));
  assert.equal(await h.run(), 1);
  writeFileSync(h.env.GIT_CONFIG_GLOBAL, real);
  const fakeGit = join(h.bin, 'git');
  for (const x of ['abc123', next.slice(1), next + 'a', '$(touch ' + h.fake + '/unexpected)', '../../x', next.toUpperCase()]) {
    writeFileSync(fakeGit, `#!/bin/sh\nprintf '%s\\trefs/heads/release\\n' '${x}'`); chmodSync(fakeGit, 0o755);
    assert.equal(await h.run(), 1, x);
  }
  rmSync(fakeGit);
  h.git('update-ref', '-d', 'refs/heads/release');
  assert.equal(await h.run(), 1);
  h.git('checkout', '-q', '--orphan', 'other');
  h.commit();
  assert.equal(await h.run(), 1);
  assert.match(h.log(), /refused/);
  assert.equal(h.running(), h.first);
  assert.doesNotMatch(h.calls(), /build|compose/);
});

test('the pause file, a stopped container, no disk space, a hand-edited .env: hands off', async (t) => {
  const h = setup(t);
  h.commit();
  await h.run([], { NEED_KB: '999999999999' });
  assert.match(h.log(), /disk/);
  writeFileSync(join(h.host, 'update', 'pause'), '');
  assert.equal(await h.run(), 0);
  rmSync(join(h.host, 'update', 'pause'));
  h.set('running', '');
  assert.equal(await h.run(), 1);
  h.set('running', h.first);
  writeFileSync(join(h.host, '.env'), `COMMIT=${'a'.repeat(40)}\n`);
  assert.equal(await h.run(), 1);
  assert.doesNotMatch(h.calls(), /build|compose/);
});

test('two at once: only one works', async (t) => {
  const h = setup(t);
  const next = h.commit();
  h.set('slow', '1');
  const codes = await Promise.all([h.run(), h.run(), h.run()]);
  assert.deepEqual(codes, [0, 0, 0]);
  assert.equal(h.calls().match(/compose build/g).length, 1);
  assert.equal(h.running(), next);
});

test('killed in the middle of the swap: the next call finishes it', async (t) => {
  for (const kind of ['good', 'badlater']) {
    const h = setup(t);
    const next = h.commit(kind);
    h.set('crash', '');
    await h.run();
    assert.ok(existsSync(join(h.host, 'update', 'swap')), h.log() + h.calls());
    await h.run();
    assert.ok(!existsSync(join(h.host, 'update', 'swap')));
    assert.equal(h.running(), kind === 'good' ? next : h.first);
  }
});

test('by hand: now, try a branch, rollback; and only 3 images stay', async (t) => {
  const h = setup(t);
  const all = [h.first];
  h.set('images/latest', 'good');
  for (let i = 0; i < 4; i++) { all.push(h.commit()); assert.equal(await h.run(), 0); }
  assert.deepEqual(h.images().sort(), [...all.slice(-3), 'latest'].sort());
  assert.equal(await h.run(['rollback', all[3]]), 0);
  assert.equal(h.running(), all[3]);
  await h.run();
  assert.equal(h.running(), all[3], 'not taken again by itself');
  assert.equal(await h.run(['rollback', 'abc']), 1);
  assert.equal(await h.run(['rollback', 'f'.repeat(40)]), 1);
  h.set('run', 'yes');
  assert.equal(await h.run(['now']), 0);
  assert.equal(h.running(), all[4]);
  h.set('run', 'no');
  h.commit('badlater', 'test-unhealthy');
  assert.equal(await h.run(['try', 'test-unhealthy']), 1);
  assert.equal(h.running(), all[4]);
  assert.match(h.log(), /back on/);
  assert.equal(await h.run(['try', '../x']), 1);
});
