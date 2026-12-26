import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  solveRoute, evaluateOrder, haversineMatrix, compareMatrices,
} from '../js/optimize.js';

const T0 = Date.UTC(2026, 11, 24, 1, 0, 0); // 5pm Pacific
const MIN = 60 * 1000;

function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randomPoints(n, seed) {
  const r = rng(seed);
  return Array.from({ length: n }, () => ({ lat: 45.6 + r() * 0.1, lng: -122.6 + r() * 0.1 }));
}

function asymMatrix(n, seed) {
  const r = rng(seed);
  const { durations } = haversineMatrix(randomPoints(n, seed));
  return durations.map((row, i) => row.map((d, j) => (i === j ? 0 : Math.round(d * (0.8 + r() * 0.5)))));
}

function permutations(arr) {
  if (arr.length <= 1) return [arr.slice()];
  const out = [];
  arr.forEach((x, i) => {
    const rest = arr.slice(0, i).concat(arr.slice(i + 1));
    for (const p of permutations(rest)) out.push([x, ...p]);
  });
  return out;
}

function bruteForce(input) {
  const n = input.durations.length;
  const mids = [];
  for (let i = 0; i < n; i++) if (i !== input.start && i !== input.end) mids.push(i);
  let best = Infinity;
  for (const p of permutations(mids)) {
    const order = [input.start, ...p];
    if (input.end != null) order.push(input.end);
    best = Math.min(best, evaluateOrder(input, order).cost);
  }
  return best;
}

test('single stop', () => {
  const r = solveRoute({ durations: [[0]], start: 0, startTime: T0, serviceSec: 300 });
  assert.deepEqual(r.order, [0]);
  assert.equal(r.legs.length, 0);
  assert.equal(r.finishTime, T0);
  assert.equal(r.unreachable, false);
});

test('two stops', () => {
  const r = solveRoute({ durations: [[0, 120], [90, 0]], start: 0, startTime: T0, serviceSec: 300 });
  assert.deepEqual(r.order, [0, 1]);
  assert.equal(r.totalTravelSec, 120);
  assert.equal(r.timeline[1].arrive, T0 + 120000);
  assert.equal(r.timeline[1].depart, T0 + 420000);
  assert.equal(r.finishTime, T0 + 420000);
  assert.equal(r.method, 'exact');
});

test('three stops picks the shorter chain', () => {
  // 0 -> 2 -> 1 is 100 + 100, 0 -> 1 -> 2 is 500 + 100
  const D = [[0, 500, 100], [500, 0, 100], [100, 100, 0]];
  const r = solveRoute({ durations: D, start: 0, startTime: T0, serviceSec: 0 });
  assert.deepEqual(r.order, [0, 2, 1]);
  assert.equal(r.totalTravelSec, 200);
});

test('fixed end is last and start is first', () => {
  const D = asymMatrix(6, 3);
  const r = solveRoute({ durations: D, start: 2, end: 4, startTime: T0, serviceSec: 120 });
  assert.equal(r.order[0], 2);
  assert.equal(r.order.at(-1), 4);
  assert.equal(r.order.length, 6);
  assert.deepEqual([...r.order].sort(), [0, 1, 2, 3, 4, 5]);
  assert.equal(r.cost, bruteForce({ durations: D, start: 2, end: 4, startTime: T0, serviceSec: 120 }));
});

test('round trip returns to start', () => {
  const D = asymMatrix(6, 4);
  const input = { durations: D, start: 0, end: 0, startTime: T0, serviceSec: 60 };
  const r = solveRoute(input);
  assert.equal(r.order[0], 0);
  assert.equal(r.order.at(-1), 0);
  assert.equal(r.order.length, 7);
  assert.equal(r.legs.length, 6);
  assert.equal(r.cost, bruteForce(input));
  // final stop (start again) has no singing time
  assert.equal(r.timeline.at(-1).arrive, r.timeline.at(-1).depart);
});

test('asymmetric matrix uses the cheap direction', () => {
  // going 0->1->2->0 is cheap, the reverse is expensive
  const D = [[0, 10, 1000], [1000, 0, 10], [10, 1000, 0]];
  const r = solveRoute({ durations: D, start: 0, end: 0, startTime: T0, serviceSec: 0 });
  assert.deepEqual(r.order, [0, 1, 2, 0]);
  assert.equal(r.totalTravelSec, 30);
});

test('exact equals brute force on random 7-stop instances', () => {
  for (let s = 1; s <= 8; s++) {
    const D = asymMatrix(7, s * 11);
    const r = rng(s);
    const windows = s % 2 === 0
      ? D.map((_, i) => (i > 0 && r() < 0.4 ? { earliest: T0 + r() * 40 * MIN, latest: T0 + (20 + r() * 60) * MIN } : null))
      : undefined;
    for (const end of [null, 0, 6]) {
      const input = { durations: D, start: 0, end, startTime: T0, serviceSec: 300, windows };
      const res = solveRoute(input);
      assert.equal(res.method, 'exact');
      const bf = bruteForce(input);
      assert.ok(Math.abs(res.cost - bf) < 1e-6, `seed ${s} end ${end}: exact ${res.cost} vs brute ${bf}`);
    }
  }
});

test('exact equals brute force with distance objective', () => {
  for (let s = 1; s <= 4; s++) {
    const { durations, distances } = haversineMatrix(randomPoints(7, s + 100));
    const input = { durations, distances, start: 0, end: null, startTime: T0, serviceSec: 120, objective: 'distance' };
    const res = solveRoute(input);
    assert.ok(Math.abs(res.cost - bruteForce(input)) < 1e-6);
    assert.equal(res.cost, res.totalDistanceM);
  }
});

test('heuristic within 5% of exact on random 10-stop instances', () => {
  for (let s = 1; s <= 10; s++) {
    const D = asymMatrix(11, s * 7);
    const base = { durations: D, start: 0, end: s % 2 ? null : 0, startTime: T0, serviceSec: 240 };
    const ex = solveRoute({ ...base, method: 'exact' });
    const he = solveRoute({ ...base, method: 'heuristic' });
    assert.equal(he.method, 'heuristic');
    assert.ok(he.cost <= ex.cost * 1.05 + 1e-6, `seed ${s}: heuristic ${he.cost} vs exact ${ex.cost}`);
    assert.ok(he.cost >= ex.cost - 1e-6);
  }
});

test('60 stops solves in under 1 second', () => {
  const { durations, distances } = haversineMatrix(randomPoints(60, 99));
  const t = performance.now();
  const r = solveRoute({ durations, distances, start: 0, end: null, startTime: T0, serviceSec: 300 });
  const ms = performance.now() - t;
  assert.equal(r.method, 'heuristic');
  assert.equal(r.order.length, 60);
  assert.equal(new Set(r.order).size, 60);
  assert.ok(ms < 1000, `took ${ms.toFixed(0)} ms`);
  const asEntered = evaluateOrder({ durations, start: 0, startTime: T0, serviceSec: 300 }, [...Array(60).keys()]);
  assert.ok(r.totalTravelSec < asEntered.totalTravelSec);
});

test('60 stops with windows and round trip stays under 1 second', () => {
  const { durations } = haversineMatrix(randomPoints(60, 5));
  const windows = durations.map((_, i) => (i % 10 === 3 ? { latest: T0 + 60 * MIN } : null));
  const t = performance.now();
  const r = solveRoute({ durations, start: 0, end: 0, startTime: T0, serviceSec: 180, windows });
  assert.ok(performance.now() - t < 1000);
  assert.equal(r.order.length, 61);
});

test('latest window pulls a stop early in the route', () => {
  // stop 3 is on the far side, but must be visited by 5:20pm
  const D = [
    [0, 300, 600, 900],
    [300, 0, 300, 600],
    [600, 300, 0, 300],
    [900, 600, 300, 0],
  ];
  const base = { durations: D, start: 0, startTime: T0, serviceSec: 600 };
  const free = solveRoute(base);
  assert.deepEqual(free.order, [0, 1, 2, 3]);
  const windows = [null, null, null, { latest: T0 + 20 * MIN }];
  const r = solveRoute({ ...base, windows });
  assert.equal(r.order[1], 3);
  assert.equal(r.totalLateSec, 0);
  assert.equal(r.timeline[1].late, false);
  // the unconstrained order would be late at stop 3
  const naive = evaluateOrder({ ...base, windows }, [0, 1, 2, 3]);
  assert.ok(naive.totalLateSec > 0);
  assert.equal(naive.timeline[3].late, true);
});

test('earliest window causes waiting', () => {
  const D = [[0, 60], [60, 0]];
  const r = solveRoute({
    durations: D, start: 0, startTime: T0, serviceSec: 300,
    windows: [null, { earliest: T0 + 10 * MIN }],
  });
  const stop = r.timeline[1];
  assert.equal(stop.arrive, T0 + 60000);
  assert.equal(stop.waitSec, 540);
  assert.equal(stop.depart, T0 + 10 * MIN + 300000);
});

test('earliest window: visit other stops while waiting', () => {
  // stop 1 opens at +30 min; better to do 2 and 3 first than wait
  const D = [
    [0, 60, 120, 180],
    [60, 0, 60, 120],
    [120, 60, 0, 60],
    [180, 120, 60, 0],
  ];
  const r = solveRoute({
    durations: D, start: 0, end: 0, startTime: T0, serviceSec: 600,
    windows: [null, { earliest: T0 + 30 * MIN }, null, null],
  });
  assert.equal(r.order.indexOf(1), 3);
  const waits = r.timeline.reduce((s, x) => s + x.waitSec, 0);
  assert.ok(waits < 30 * 60);
});

test('unreachable legs are avoided when possible', () => {
  const D = [
    [0, null, 100],
    [100, 0, Infinity],
    [100, 100, 0],
  ];
  const r = solveRoute({ durations: D, start: 0, startTime: T0, serviceSec: 0 });
  assert.deepEqual(r.order, [0, 2, 1]);
  assert.equal(r.unreachable, false);
});

test('unreachable flagged when unavoidable', () => {
  const D = [[0, 100, undefined], [100, 0, null], [null, null, 0]];
  const r = solveRoute({ durations: D, start: 0, startTime: T0, serviceSec: 0 });
  assert.equal(r.unreachable, true);
  assert.equal(r.order.length, 3);
  const bad = r.legs.find((l) => l.travelSec === null);
  assert.ok(bad);
});

test('serviceSec array applies per stop and start has none', () => {
  const D = [[0, 60, 60], [60, 0, 60], [60, 60, 0]];
  const r = evaluateOrder({ durations: D, start: 0, startTime: T0, serviceSec: [999, 120, 600] }, [0, 1, 2]);
  assert.equal(r.timeline[0].depart, T0);
  assert.equal(r.timeline[1].depart - r.timeline[1].arrive, 120000);
  assert.equal(r.timeline[2].depart - r.timeline[2].arrive, 600000);
  assert.equal(r.finishTime, T0 + (60 + 120 + 60 + 600) * 1000);
});

test('evaluateOrder totals with distances', () => {
  const D = [[0, 60], [70, 0]];
  const M = [[0, 500], [600, 0]];
  const r = evaluateOrder({ durations: D, distances: M, start: 0, end: 0, startTime: T0, serviceSec: 0 }, [0, 1, 0]);
  assert.equal(r.totalTravelSec, 130);
  assert.equal(r.totalDistanceM, 1100);
  assert.equal(r.method, 'given');
  const noDist = evaluateOrder({ durations: D, start: 0, startTime: T0, serviceSec: 0 }, [0, 1]);
  assert.equal(noDist.totalDistanceM, null);
  assert.equal(noDist.legs[0].distanceM, null);
});

test('haversineMatrix uses road factor and speed', () => {
  // 0.01 deg latitude is about 1112 m
  const { durations, distances } = haversineMatrix([{ lat: 45, lng: -122 }, { lat: 45.01, lng: -122 }], 36);
  assert.equal(distances[0][0], 0);
  assert.ok(Math.abs(distances[0][1] - 1112 * 1.3) < 3);
  assert.equal(distances[0][1], distances[1][0]);
  // 36 km/h = 10 m/s
  assert.ok(Math.abs(durations[0][1] - distances[0][1] / 10) <= 1);
});

test('compareMatrices', () => {
  const a = [[0, 110, 50], [90, 0, null], [100, 100, 0]];
  const b = [[0, 100, 0], [100, 0, 100], [100, 100, 0]];
  const c = compareMatrices(a, b);
  assert.equal(c.pairs, 4);
  assert.equal(c.maxAbsPctDiff, 10);
  assert.equal(c.meanAbsPctDiff, 5);
  assert.deepEqual(compareMatrices(b, b), { meanAbsPctDiff: 0, maxAbsPctDiff: 0, pairs: 5 });
});

// ---------- suggestInsertion ----------
import { suggestInsertion } from '../js/optimize.js';

// Points on a line: 0 start at x=0, 1 at x=10, 2 at x=20, 3 at x=30, 4 (new) at x=15. 1 sec per unit.
function lineMatrix(xs) {
  return xs.map((a) => xs.map((b) => Math.abs(a - b) * 60));
}

test('suggestInsertion picks the gap that adds the least time', () => {
  const D = lineMatrix([0, 10, 20, 30, 15]);
  const input = { durations: D, start: 0, startTime: T0, serviceSec: 0 };
  const s = suggestInsertion(input, [0, 1, 2, 3], 4);
  assert.equal(s.length, 3);
  assert.equal(s[0].position, 2); // between 10 and 20: no detour
  assert.deepEqual(s[0].order, [0, 1, 4, 2, 3]);
  assert.equal(s[0].addedSec, 0);
  assert.equal(s[0].lateChange, 0);
  assert.ok(s[1].addedSec >= s[0].addedSec && s[2].addedSec >= s[1].addedSec);
});

test('suggestInsertion counts lateness, not just driving', () => {
  // New stop 4 sits right next to the last house (1 min) but is 10 min from the start.
  const D = lineMatrix([0, 10, 20, 30, 0]);
  for (const [a, b, m] of [[0, 4, 10], [1, 4, 25], [2, 4, 25], [3, 4, 1]]) { D[a][b] = m * 60; D[b][a] = m * 60; }
  const free = suggestInsertion({ durations: D, start: 0, startTime: T0, serviceSec: 0 }, [0, 1, 2, 3], 4);
  assert.equal(free[0].position, 4); // shortest drive: at the end
  // It must be reached within 12 minutes of the start: only the first gap keeps it on time.
  const windows = [null, null, null, null, { latest: T0 + 12 * MIN }];
  const input = { durations: D, start: 0, startTime: T0, serviceSec: 0, windows };
  const s = suggestInsertion(input, [0, 1, 2, 3], 4);
  assert.equal(s[0].position, 1);
  assert.equal(s[0].lateChange, 0);
  assert.ok(s[0].addedSec > 0);
  assert.ok(s.slice(1).every((o) => o.lateChange === 1 && o.lateSecChange > 0));
});

test('suggestInsertion never goes after a fixed end and respects opts.after', () => {
  const D = lineMatrix([0, 10, 20, 30, 15, 40]);
  const input = { durations: D, start: 0, end: 5, startTime: T0, serviceSec: 0 };
  const all = suggestInsertion(input, [0, 1, 2, 3, 5], 4, { limit: 10 });
  assert.equal(all.length, 4); // gaps 1..4, not after the end
  assert.ok(all.every((o) => o.order[o.order.length - 1] === 5));
  const underway = suggestInsertion(input, [0, 1, 2, 3, 5], 4, { after: 2, limit: 10 });
  assert.deepEqual(underway.map((o) => o.position).sort(), [3, 4]);
  assert.equal(underway[0].position, 3);
});

test('ignoreEndLeg: the drive to the kept last house does not change the order or the insert suggestion', () => {
  // Order 0,1,2 then end; new stop 3 sits at 2, but far from end.
  const D = Array.from({ length: 5 }, () => Array(5).fill(0));
  const set = (a, b, m) => { D[a][b] = D[b][a] = m * 60; };
  set(0, 1, 10); set(0, 2, 20); set(0, 3, 21); set(0, 4, 30);
  set(1, 2, 10); set(1, 3, 11); set(1, 4, 20);
  set(2, 3, 1); set(2, 4, 10);
  set(3, 4, 1000);
  const base = { durations: D, start: 0, startTime: T0, serviceSec: 0 };
  const fixed = { ...base, end: 4 };
  // Without the flag, the huge drive 3 -> 4 pushes 3 before 2.
  assert.deepEqual(solveRoute(fixed).order, [0, 1, 3, 2, 4]);
  const ignored = { ...fixed, ignoreEndLeg: true };
  assert.deepEqual(solveRoute(ignored).order, [0, 1, 2, 3, 4]); // end leg ignored: 3 last before the kept house
  const s = suggestInsertion(ignored, [0, 1, 2, 4], 3, { limit: 3 });
  assert.equal(s[0].position, 3);
  assert.equal(s[0].order.at(-1), 4);
  assert.equal(s[0].addedSec, 60);
  assert.equal(s[0].cost, 1260);
  // Changing the drive into the kept house changes nothing when the flag is on.
  const D2 = D.map((r) => r.slice());
  for (let i = 0; i < 5; i++) { D2[i][4] = D2[4][i] = 5; }
  D2[3][4] = D2[4][3] = 1000;
  const s2 = suggestInsertion({ ...ignored, durations: D2 }, [0, 1, 2, 4], 3, { limit: 3 });
  assert.deepEqual(s2.map((o) => [o.position, o.addedSec, o.cost]), s.map((o) => [o.position, o.addedSec, o.cost]));
});

test('suggestInsertion handles an empty route and a single gap', () => {
  const D = lineMatrix([0, 15]);
  const s = suggestInsertion({ durations: D, start: 0, startTime: T0, serviceSec: 0 }, [0], 1);
  assert.equal(s.length, 1);
  assert.deepEqual(s[0].order, [0, 1]);
  assert.equal(s[0].addedSec, 15 * 60);
});

// ---------- fixed start (the church), end anywhere ----------

test('fixed start, open end: first leg counts and the route ends at the far house', () => {
  // start at x=0 (church), houses at 30, 10, 20: best is 10, 20, 30 and no return trip.
  const D = lineMatrix([0, 30, 10, 20]);
  const r = solveRoute({ durations: D, start: 0, end: null, startTime: T0, serviceSec: [0, 300, 300, 300] });
  assert.deepEqual(r.order, [0, 2, 3, 1]);
  assert.equal(r.totalTravelSec, 30 * 60);
  assert.equal(r.timeline[1].arrive, T0 + 10 * MIN);
  assert.equal(r.finishTime, T0 + (30 * 60 + 900) * 1000);
});

test('suggestInsertion can put a new house right after the start', () => {
  const D = lineMatrix([0, 20, 30, 10]);
  const s = suggestInsertion({ durations: D, start: 0, startTime: T0, serviceSec: 0 }, [0, 1, 2], 3);
  assert.equal(s[0].position, 1);
  assert.equal(s[0].addedSec, 0);
});
