// Synthetic unit tests for Layer-0 invariants and bracketing in src/matching.js.
// Run: node --test checks/layer0.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const M = createRequire(import.meta.url)(join(root, 'src', 'matching.js'));

// Build a synthetic course polyline around lat0, lng0 with a 200 m east-west
// gap covered by a straight road bypass between the entry and exit points.
const LAT0 = 52.0, LNG0 = 17.0;
const M_PER_LAT = 111320;
const M_PER_LNG = 111320 * Math.cos(M.rad(LAT0));
const pt = (x, y, t) => [LAT0 + y / M_PER_LAT, LNG0 + x / M_PER_LNG, 0, t, null];

// Simple U-shaped detour course: (0,0) -> (0,100) -> (100,100) -> (100,0) -> (200,0)
// Bypass straight along y=0 from (0,0) to (100,0) saves 200 m (arc=300 m, path=100 m).
function makeUCourse() {
  const course = [pt(0, 0), pt(0, 100), pt(100, 100), pt(100, 0), pt(200, 0)].map(([a, b]) => [a, b]);
  const cum = M.courseCumulative(course);
  const roads = [{ pts: [[LAT0, LNG0], [LAT0, LNG0 + 200 / M_PER_LNG]], t: 'unclassified' }];
  const roadGrid = M.buildRoadGrid(roads);
  const cover = new Uint8Array([0, 0, 0, 1]); // segments 0..2 skipped (300 m arc)
  return { course, cum, roadGrid, cover };
}

test('bracketFixes ignores pre-start finish-area fixes and post-abandon returns', () => {
  // Pre-start standing at finish (s=1000), real pass across [100, 400], then return to start (s=0).
  const s = [1000, 990, 0, 50, 95, 410, 500, 0, 10];
  assert.deepEqual(M.bracketFixes(s, 100, 400), [4, 5]);
});

test('bracketFixes returns null when no fix crosses gap end after gap start', () => {
  const s = [1000, 990, 0, 50, 95];
  assert.equal(M.bracketFixes(s, 100, 400), null);
});

test('valid dense on-road shortcut is confirmed', () => {
  const { course, cum, roadGrid, cover } = makeUCourse();
  const pts = [pt(0, 0, 0), pt(25, 0, 5), pt(50, 0, 10), pt(75, 0, 15), pt(100, 0, 20), pt(200, 0, 35)];
  // Intermediate fixes carry forward off-course past lo+5 (s=10) so bracketFixes returns [0, 4]:
  // arcJump=300 m, path=100 m, dur=20 s (pathSpeed=5 m/s, progressSpeed=15 m/s, saved=200 m).
  const proj = { s: [0, 10, 10, 10, 300, 400], d: pts.map(() => 0), cover };
  const { cuts } = M.detectCuts(pts, proj, course, cum, roadGrid);
  assert.equal(cuts.length, 1);
  assert.equal(cuts[0].conf, 'confirmed');
  assert.equal(cuts[0].saved, 200);
});

test('loop-wrap teleport (saved > arc and extreme progress speed) is rejected', () => {
  const course = [];
  for (let i = 0; i <= 180; i++) course.push([LAT0, LNG0 + (i * 1000) / M_PER_LNG]);
  const cum = M.courseCumulative(course);
  const roadGrid = M.buildRoadGrid([{ pts: [course[0], course[course.length - 1]], t: 'secondary' }]);
  const cover = new Uint8Array(course.length - 1); // all uncovered (180 km)
  const pts = [pt(0, 0, 0), pt(191, 0, 30)];
  // Simulate pyra300-003: arcJump = 314,620 m over 30 s with only 191 m ridden.
  const proj = { s: [0, 314620], d: [0, 0], cover };
  const { cuts } = M.detectCuts(pts, proj, course, cum, roadGrid);
  assert.equal(cuts.length, 0);
});

test('dense 5 s bracket overshoot (saved > arc) is rejected', () => {
  // Simulate zs100-001: arc = 133 m, path = 45 m, arcJump = 251 m (saved = 206 m > 133 m).
  const course = [pt(0, 0), pt(0, 66.5), pt(66.5, 66.5)].map(([a, b]) => [a, b]);
  const cum = M.courseCumulative(course);
  const roadGrid = M.buildRoadGrid([{ pts: [[LAT0, LNG0], [LAT0, LNG0 + 100 / M_PER_LNG]], t: 'residential' }]);
  const cover = new Uint8Array([0, 0]);
  const pts = [pt(0, 0, 0), pt(22.5, 0, 5), pt(45, 0, 10)];
  const proj = { s: [0, 0, 251], d: [0, 0, 0], cover };
  const { cuts } = M.detectCuts(pts, proj, course, cum, roadGrid);
  assert.equal(cuts.length, 0);
});

test('long tracker dropout (maxDt > 120 s) is downgraded to artifact', () => {
  const { course, cum, roadGrid, cover } = makeUCourse();
  const pts = [pt(0, 0, 0), pt(100, 0, 170), pt(200, 0, 190)];
  const proj = { s: [0, 300, 400], d: [0, 0, 0], cover };
  const { cuts } = M.detectCuts(pts, proj, course, cum, roadGrid);
  assert.equal(cuts.length, 1);
  assert.equal(cuts[0].conf, 'artifact');
  assert.equal(cuts[0].maxDt, 170);
});

test('fast descent / switchback cut (progressSpeed ~22 m/s, saved <= arc) is kept', () => {
  // 450 m uncovered arc bypassed by 150 m in 20 s: pathSpeed = 7.5 m/s, progressSpeed = 22.5 m/s, saved = 300 <= 450.
  const course = [pt(0, 0), pt(0, 150), pt(150, 150), pt(150, 0), pt(250, 0)].map(([a, b]) => [a, b]);
  const cum = M.courseCumulative(course);
  const roadGrid = M.buildRoadGrid([{ pts: [[LAT0, LNG0], [LAT0, LNG0 + 250 / M_PER_LNG]], t: 'secondary' }]);
  const cover = new Uint8Array([0, 0, 0, 1]);
  const pts = [pt(0, 0, 0), pt(150, 0, 20), pt(250, 0, 35)];
  const proj = { s: [0, 450, 550], d: [0, 0, 0], cover };
  const { cuts } = M.detectCuts(pts, proj, course, cum, roadGrid);
  assert.equal(cuts.length, 1);
  assert.equal(cuts[0].conf, 'probable');
  assert.equal(cuts[0].saved, 300);
});

test('saved === arc boundary passes, saved > arc fails', () => {
  // Compute exact spherical arc and pathLen so we sit precisely on saved === arc.
  const course = [pt(0, 0), pt(0, 100), pt(100, 100)].map(([a, b]) => [a, b]);
  const cum = M.courseCumulative(course);
  const arc = cum[cum.length - 1];
  const roadGrid = M.buildRoadGrid([{ pts: [[LAT0, LNG0], [LAT0, LNG0 + 200 / M_PER_LNG]], t: 'secondary' }]);
  const cover = new Uint8Array([0, 0]);
  const pts = [pt(0, 0, 0), pt(100, 0, 30)];
  const pathLen = M.hav(pts[0][0], pts[0][1], pts[1][0], pts[1][1]);
  const pass = M.detectCuts(pts, { s: [0, arc + pathLen], d: [0, 0], cover }, course, cum, roadGrid);
  const fail = M.detectCuts(pts, { s: [0, arc + pathLen + 1], d: [0, 0], cover }, course, cum, roadGrid);
  assert.equal(pass.cuts.length, 1);
  assert.equal(fail.cuts.length, 0);
});

test('bracketFixes handles pre-start fix that is already <= lo + 5', () => {
  // Pre-start standing at s=0 (also <= lo+5), then riding forward across [100, 400].
  const s = [0, 0, 50, 95, 410, 500];
  assert.deepEqual(M.bracketFixes(s, 100, 400), [3, 4]);
});

test('bracketFixes walks i0 back across frozen-s off-course plateau to departure fix', () => {
  // Fixes 3..5 are >150 m off-course so projectTrack freezes s at fix 2 (95 m).
  const s = [0, 50, 95, 95, 95, 95, 410, 500];
  const d = [2, 3, 5, 180, 350, 520, 4, 2];
  assert.deepEqual(M.bracketFixes(s, 100, 400, d), [2, 6]);
});

test('bracketFixes does not rewind past stationary on-course fixes', () => {
  // Rider stood still on the course (d <= COVER_TOL) before crossing the gap.
  const s = [0, 95, 95, 95, 410];
  const d = [2, 4, 4, 4, 3];
  assert.deepEqual(M.bracketFixes(s, 100, 400, d), [3, 4]);
});

test('large off-course bypass with frozen s is kept with honest path, dur, and saved', () => {
  // 2,000 m U-shaped detour course: (0,0) -> (0,400) -> (1200,400) -> (1200,0) -> (1400,0)
  // Rider rides straight along y=0 (bypass = 1,200 m over 7x30 s = 210 s), staying >150 m from
  // the course in the middle so HMM freezes s=0 on intermediate fixes 1..6.
  const course = [pt(0, 0), pt(0, 400), pt(1200, 400), pt(1200, 0), pt(1400, 0)].map(([a, b]) => [a, b]);
  const cum = M.courseCumulative(course);
  const roadGrid = M.buildRoadGrid([{ pts: [[LAT0, LNG0], [LAT0, LNG0 + 1400 / M_PER_LNG]], t: 'secondary' }]);
  const cover = new Uint8Array([0, 0, 0, 1]);
  const pts = [];
  for (let i = 0; i <= 7; i++) pts.push(pt((1200 * i) / 7, 0, i * 30));
  pts.push(pt(1400, 0, 240));
  const proj = {
    s: [0, 0, 0, 0, 0, 0, 0, 2000, 2200],
    d: [0, 171, 343, 400, 400, 343, 171, 0, 0],
    cover,
  };
  const { cuts } = M.detectCuts(pts, proj, course, cum, roadGrid);
  assert.equal(cuts.length, 1);
  assert.equal(cuts[0].dur, 210);
  assert.ok(Math.abs(cuts[0].path - 1200) <= 10, `expected path ~1200, got ${cuts[0].path}`);
  assert.ok(Math.abs(cuts[0].saved - 800) <= 10, `expected saved ~800, got ${cuts[0].saved}`);
  assert.equal(cuts[0].conf, 'probable');
});

test('off-course shop detour (path > arc) with frozen s is not falsely flagged as a shortcut', () => {
  // 440 m course arc bypassed by a 1,200 m southward shop detour (d up to 500 m, frozen s=0).
  const course = [pt(0, 0), pt(0, 120), pt(200, 120), pt(200, 0), pt(350, 0)].map(([a, b]) => [a, b]);
  const cum = M.courseCumulative(course);
  const roadGrid = M.buildRoadGrid([
    { pts: [[LAT0, LNG0], [LAT0 - 500 / M_PER_LAT, LNG0 + 100 / M_PER_LNG], [LAT0, LNG0 + 200 / M_PER_LNG]], t: 'residential' },
  ]);
  const cover = new Uint8Array([0, 0, 0, 1]);
  const pts = [
    pt(0, 0, 0),
    pt(30, -200, 30),
    pt(60, -400, 60),
    pt(100, -500, 120),
    pt(140, -350, 180),
    pt(175, -180, 210),
    pt(200, 0, 240),
    pt(350, 0, 270),
  ];
  const proj = {
    s: [0, 0, 0, 0, 0, 0, 440, 590],
    d: [0, 202, 404, 510, 355, 182, 0, 0],
    cover,
  };
  const { cuts } = M.detectCuts(pts, proj, course, cum, roadGrid);
  assert.equal(cuts.length, 0);
});

test('projOnSeg scales longitude by cos(lat) and preserves strict [0, 1] bounds', () => {
  // 45° NE diagonal segment of ~141.4 m at 52°N: (0,0) -> (100,100) m.
  const course = [pt(0, 0), pt(100, 100)].map(([a, b]) => [a, b]);
  const cum = M.courseCumulative(course);
  // Point (30, 70) m is strictly perpendicular to midpoint (50, 50) at 20*sqrt(2) ≈ 28.28 m.
  // Without cos(lat) scaling, unscaled degrees skew t away from 0.5 and inflate dist > 30 m.
  const pMid = pt(30, 70, 0);
  const r = M.projOnSeg(pMid, 0, course, cum);
  assert.ok(r, 'perpendicular projection onto midpoint should succeed');
  const exactD = M.distPtSeg(pMid[0], pMid[1], course[0], course[1]);
  assert.ok(Math.abs(r.dist - exactD) < 0.05, `expected dist ≈ ${exactD.toFixed(2)} m, got ${r.dist.toFixed(2)} m`);
  assert.ok(r.dist < M.COVER_TOL, `expected dist < ${M.COVER_TOL} m, got ${r.dist.toFixed(2)} m`);
  assert.ok(Math.abs(r.s - cum[1] / 2) < 0.5, `expected s ≈ ${(cum[1] / 2).toFixed(1)} m, got ${r.s.toFixed(1)} m`);
  // Point past segment endpoint must still return null so endpoint proximity cannot mark a whole segment covered.
  assert.equal(M.projOnSeg(pt(120, 120, 0), 0, course, cum), null);
});

test('detectCuts emits pathCoords with all intermediate bracketed fixes', () => {
  const { course, cum, roadGrid, cover } = makeUCourse();
  const pts = [pt(0, 0, 0), pt(25, 10, 5), pt(50, 15, 10), pt(75, 10, 15), pt(100, 0, 20), pt(200, 0, 35)];
  const proj = { s: [0, 10, 10, 10, 300, 400], d: pts.map(() => 0), cover };
  const { cuts } = M.detectCuts(pts, proj, course, cum, roadGrid);
  assert.equal(cuts.length, 1);
  assert.deepEqual(cuts[0].chordCoords, [[pts[0][0], pts[0][1]], [pts[4][0], pts[4][1]]]);
  assert.deepEqual(cuts[0].pathCoords, pts.slice(0, 5).map(p => [p[0], p[1]]));
});
