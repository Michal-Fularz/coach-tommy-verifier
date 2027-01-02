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
  const roads = [{ pts: [[LAT0, LNG0], [LAT0, LNG0 + 100 / M_PER_LNG], [LAT0, LNG0 + 200 / M_PER_LNG]], t: 'unclassified' }];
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
  assert.equal(cuts[0].kind, 'shortcut');
  assert.equal(cuts[0].beyondCorridor, false);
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
  // 450 m uncovered arc bypassed by 150 m in 20 s with an intermediate bypass fix:
  // pathSpeed = 7.5 m/s, progressSpeed = 22.5 m/s, saved = 300 <= 450, maxDt = 12 s.
  const course = [pt(0, 0), pt(0, 150), pt(150, 150), pt(150, 0), pt(250, 0)].map(([a, b]) => [a, b]);
  const cum = M.courseCumulative(course);
  const segGrid = M.buildSegGrid(course);
  const roadGrid = M.buildRoadGrid(
    [{ pts: [[LAT0, LNG0], [LAT0, LNG0 + 150 / M_PER_LNG], [LAT0, LNG0 + 250 / M_PER_LNG]], t: 'secondary' }],
    course, segGrid
  );
  const cover = new Uint8Array([0, 0, 0, 1]);
  const pts = [pt(0, 0, 0), pt(75, 0, 12), pt(150, 0, 20), pt(250, 0, 35)];
  const proj = { s: [0, 10, 450, 550], d: [0, 75, 0, 0], cover };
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

test('bracketFixes walks i0 back across non-frozen 31-150 m off-course fixes and walks i1 forward without crossing s < hi', () => {
  // Non-frozen nudged-s off-course fixes (31-150 m, like zs50-002): HMM nudges s slightly
  // while d > COVER_TOL on both departure (fixes 2..4) and rejoin (fixes 5..6).
  const s = [0, 80, 92, 98, 103, 405, 420, 450, 500];
  const d = [4, 12, 45, 85, 110, 75, 42, 8, 3];
  assert.deepEqual(M.bracketFixes(s, 100, 400, d), [1, 7]);

  // Regression for brevet108-003 pre-start wrap: fix 2 sits off-course near finish
  // (s=108000 >= hi=400, d=65 > COVER_TOL) followed by race start (s=23 < hi).
  // The s[i1 + 1] >= hi guard MUST stop i1 at 2 instead of walking into s=23.
  const sWrap = [10, 95, 108000, 23, 50, 90, 410];
  const dWrap = [5, 8, 65, 6, 4, 5, 3];
  assert.deepEqual(M.bracketFixes(sWrap, 100, 400, dWrap), [1, 2]);
});

test('stackable bypass rule flags multi-fix >150 m off-course detours (ratio < 1.2 and saved < 0) but ignores <=150 m parallel GPS drift', () => {
  assert.equal(M.CAND_R, 150);
  assert.equal(M.ROAD_CORRIDOR, 2000);

  // 1) Multi-fix >150 m shorter bypass with ratio < 1.2 (e.g. korba2025-001 / korba2026-002):
  //    course arc = 1,100 m: (0,0) -> (0,250) -> (600,250) -> (600,0) -> (800,0)
  //    rider detours south via y=-400 m, path ≈ 1,000 m (ratio ≈ 1.10 < 1.2, saved ≈ 100 m > 0, maxDev = 400 > 150).
  const courseShort = [pt(0, 0), pt(0, 250), pt(600, 250), pt(600, 0), pt(800, 0)].map(([a, b]) => [a, b]);
  const cumShort = M.courseCumulative(courseShort);
  const roadShort = M.buildRoadGrid([{
    pts: [[LAT0, LNG0], [LAT0 - 400 / M_PER_LAT, LNG0 + 300 / M_PER_LNG], [LAT0, LNG0 + 600 / M_PER_LNG]],
    t: 'secondary',
  }]);
  const ptsShort = [
    pt(0, 0, 0), pt(150, -200, 30), pt(300, -400, 60), pt(450, -200, 90), pt(600, 0, 120), pt(800, 0, 150),
  ];
  const projShort = {
    s: [0, 0, 0, 0, cumShort[3], cumShort[4]],
    d: [0, 250, 400, 250, 0, 0],
    cover: new Uint8Array([0, 0, 0, 1]),
  };
  const resShort = M.detectCuts(ptsShort, projShort, courseShort, cumShort, roadShort);
  assert.equal(resShort.cuts.length, 1);
  assert.equal(resShort.cuts[0].kind, 'bypass');
  assert.equal(resShort.cuts[0].beyondCorridor, false);
  assert.equal(resShort.cuts[0].conf, 'probable');
  assert.ok(resShort.cuts[0].saved > 0 && resShort.cuts[0].arc / resShort.cuts[0].path < M.CUT_RATIO);

  // 2) Off-course shop / longer asphalt detour (path > arc, saved < 0, maxDev = 510 > 150):
  //    440 m course arc bypassed by a ~1,150 m southward detour -> flagged with kind: 'bypass' and saved < 0.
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
  assert.equal(cuts.length, 1);
  assert.equal(cuts[0].kind, 'bypass');
  assert.ok(cuts[0].saved < 0, `expected negative saved for longer detour, got ${cuts[0].saved}`);

  // 3) Shallow <= 150 m parallel GPS drift with ratio <= 1.2 must NOT trigger isBypass.
  const straightCourse = [pt(0, 0), pt(500, 0), pt(600, 0)].map(([a, b]) => [a, b]);
  const cumStraight = M.courseCumulative(straightCourse);
  const driftPts = [
    pt(0, 0, 0), pt(125, -80, 30), pt(250, -120, 60), pt(375, -80, 90), pt(500, 0, 120), pt(600, 0, 140),
  ];
  const driftProj = {
    s: [0, 125, 250, 375, 500, 600],
    d: [0, 80, 120, 80, 0, 0],
    cover: new Uint8Array([0, 1]),
  };
  const driftRes = M.detectCuts(driftPts, driftProj, straightCourse, cumStraight, null);
  assert.equal(driftRes.cuts.length, 0);
});

test('beyondCorridor (>2000 m, multi-fix) classifies by cadence without roadGrid, but respects maxDt > 120 s and 2-fix guard', () => {
  // Course loops north (4,000 m arc); rider rides 2,500 m south (beyond ROAD_CORRIDOR = 2,000 m) with empty roadGrid.
  const course = [pt(0, 0), pt(0, 1000), pt(2000, 1000), pt(2000, 0), pt(2200, 0)].map(([a, b]) => [a, b]);
  const cum = M.courseCumulative(course);
  const cover = new Uint8Array([0, 0, 0, 1]);

  // Multi-fix with 30 s cadence (maxDt <= 120 s) and empty roadGrid -> probable, beyondCorridor = true.
  const ptsProb = [
    pt(0, 0, 0),
    pt(300, -1200, 100),
    pt(700, -2400, 220),
    pt(1300, -2400, 340),
    pt(1700, -1200, 460),
    pt(2000, 0, 580),
    pt(2200, 0, 610),
  ];
  const projProb = {
    s: [0, 0, 0, 0, 0, cum[3], cum[4]],
    d: [0, 1237, 2500, 2500, 1237, 0, 0],
    cover,
  };
  const probRes = M.detectCuts(ptsProb, projProb, course, cum, null);
  assert.equal(probRes.cuts.length, 1);
  assert.equal(probRes.cuts[0].beyondCorridor, true);
  assert.equal(probRes.cuts[0].roadFrac, 0);
  assert.equal(probRes.cuts[0].conf, 'probable');

  // Dropout (maxDt = 150 s > CUT_MAX_DT) beyond 2 km still becomes artifact.
  const ptsDrop = ptsProb.map((p, i) => [p[0], p[1], p[2], i >= 3 ? p[3] + 30 : p[3], p[4]]);
  const dropRes = M.detectCuts(ptsDrop, projProb, course, cum, null);
  assert.equal(dropRes.cuts.length, 1);
  assert.equal(dropRes.cuts[0].beyondCorridor, true);
  assert.equal(dropRes.cuts[0].conf, 'artifact');

  // 2-fix gap (i1 - i0 === 1, maxDt = 100 s <= 120 s) even with d > 2000 m is NOT auto-promoted (beyondCorridor = false -> artifact).
  const courseTwo = [pt(0, 0), pt(0, 500), pt(1000, 500), pt(1000, 0), pt(1200, 0)].map(([a, b]) => [a, b]);
  const cumTwo = M.courseCumulative(courseTwo);
  const ptsTwo = [pt(0, 0, 0), pt(1000, 0, 100), pt(1200, 0, 120)];
  const projTwo = {
    s: [0, cumTwo[3], cumTwo[4]],
    d: [2500, 0, 0],
    cover,
  };
  const twoRes = M.detectCuts(ptsTwo, projTwo, courseTwo, cumTwo, null);
  assert.equal(twoRes.cuts.length, 1);
  assert.equal(twoRes.cuts[0].beyondCorridor, false);
  assert.equal(twoRes.cuts[0].conf, 'artifact');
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

test('2-fix gap (0 off-course fixes) on a bypass road is capped at uncertain; 3+ fixes reaches probable/confirmed', () => {
  const { course, cum, cover } = makeUCourse();
  const segGrid = M.buildSegGrid(course);
  const roads = [{ pts: [[LAT0, LNG0], [LAT0, LNG0 + 100 / M_PER_LNG], [LAT0, LNG0 + 200 / M_PER_LNG]], t: 'unclassified' }];
  const roadGrid = M.buildRoadGrid(roads, course, segGrid);

  // 2-fix sparse gap (maxDt = 20 s): never placed rider off course -> capped at uncertain.
  const twoSparse = M.detectCuts(
    [pt(0, 0, 0), pt(100, 0, 20), pt(200, 0, 35)],
    { s: [0, 300, 400], d: [0, 0, 0], cover },
    course, cum, roadGrid
  );
  assert.equal(twoSparse.cuts.length, 1);
  assert.equal(twoSparse.cuts[0].roadFrac, 100);
  assert.equal(twoSparse.cuts[0].conf, 'uncertain');

  // 2-fix dense gap (maxDt = 10 s): still 0 off-course fixes -> capped at uncertain, not confirmed.
  const twoDense = M.detectCuts(
    [pt(0, 0, 0), pt(100, 0, 10), pt(200, 0, 20)],
    { s: [0, 300, 400], d: [0, 0, 0], cover },
    course, cum, roadGrid
  );
  assert.equal(twoDense.cuts.length, 1);
  assert.equal(twoDense.cuts[0].roadFrac, 100);
  assert.equal(twoDense.cuts[0].conf, 'uncertain');

  // 2-fix gap with no road stays artifact (cap never upgrades artifact).
  const twoNoRoad = M.detectCuts(
    [pt(0, 0, 0), pt(100, 0, 20), pt(200, 0, 35)],
    { s: [0, 300, 400], d: [0, 0, 0], cover },
    course, cum, null
  );
  assert.equal(twoNoRoad.cuts.length, 1);
  assert.equal(twoNoRoad.cuts[0].conf, 'artifact');

  // 3-fix cut (1 intermediate off-course fix) with maxDt = 12 s -> probable.
  const threeProbable = M.detectCuts(
    [pt(0, 0, 0), pt(50, 0, 12), pt(100, 0, 20), pt(200, 0, 35)],
    { s: [0, 10, 300, 400], d: [0, 50, 0, 0], cover },
    course, cum, roadGrid
  );
  assert.equal(threeProbable.cuts.length, 1);
  assert.equal(threeProbable.cuts[0].conf, 'probable');

  // 3-fix cut (1 intermediate off-course fix) with maxDt = 10 s -> confirmed.
  const threeConfirmed = M.detectCuts(
    [pt(0, 0, 0), pt(50, 0, 10), pt(100, 0, 20), pt(200, 0, 35)],
    { s: [0, 10, 300, 400], d: [0, 50, 0, 0], cover },
    course, cum, roadGrid
  );
  assert.equal(threeConfirmed.cuts.length, 1);
  assert.equal(threeConfirmed.cuts[0].conf, 'confirmed');
});

test('buildRoadGrid(roads, course, segGrid) drops course road so parallel GPS drift is artifact, while legacy buildRoadGrid(roads) stays backward-compatible', () => {
  // Single winding forest road (~452 m arc over 320 m east-west), plus 40 m tail.
  const course = [];
  for (let i = 0; i <= 32; i++) course.push([LAT0 + (i % 2 ? 10 : 0) / M_PER_LAT, LNG0 + (i * 10) / M_PER_LNG]);
  course.push([LAT0, LNG0 + 360 / M_PER_LNG]);
  const cum = M.courseCumulative(course);
  const segGrid = M.buildSegGrid(course);
  const roads = [{ pts: course, t: 'track' }];

  // Rider suffers 34 m southward GPS drift along the same single road (uncovered > 30 m, but within ROAD_TOL = 45 m of the course road).
  const pts = [
    pt(0, 0, 0), pt(40, -34, 10), pt(100, -34, 20), pt(160, -34, 30),
    pt(220, -34, 40), pt(280, -34, 50), pt(320, 0, 60), pt(360, 0, 70),
  ];
  const cover = new Uint8Array(course.length - 1);
  cover[course.length - 2] = 1;
  const proj = { s: [0, 10, 10, 10, 10, 10, cum[32], cum[33]], d: [0, 34, 34, 34, 34, 34, 0, 0], cover };

  // Bypass-only roadGrid excludes the course's own road -> roadFrac = 0 -> artifact.
  const bypassGrid = M.buildRoadGrid(roads, course, segGrid);
  assert.equal(bypassGrid.segs.length, 0);
  const filtered = M.detectCuts(pts, proj, course, cum, bypassGrid);
  assert.equal(filtered.cuts.length, 1);
  assert.equal(filtered.cuts[0].roadFrac, 0);
  assert.equal(filtered.cuts[0].conf, 'artifact');

  // Legacy buildRoadGrid(roads) without course/segGrid keeps all segments (backward-compatible).
  const legacyGrid = M.buildRoadGrid(roads);
  assert.equal(legacyGrid.segs.length, course.length - 1);
  const legacy = M.detectCuts(pts, proj, course, cum, legacyGrid);
  assert.equal(legacy.cuts.length, 1);
  assert.equal(legacy.cuts[0].roadFrac, 100);
  assert.equal(legacy.cuts[0].conf, 'confirmed');
});

test('buildRoadGrid(roads, course, segGrid) keeps separate parallel and diagonal bypass roads 35-40 m off-course', () => {
  const course = [];
  for (let i = 0; i <= 32; i++) course.push([LAT0 + (i % 2 ? 10 : 0) / M_PER_LAT, LNG0 + (i * 10) / M_PER_LNG]);
  course.push([LAT0, LNG0 + 360 / M_PER_LNG]);
  const cum = M.courseCumulative(course);
  const segGrid = M.buildSegGrid(course);
  const cover = new Uint8Array(course.length - 1);
  cover[course.length - 2] = 1;

  // Separate parallel bypass road 38 m south of the course, plus the course road itself.
  const parallelRoad = { pts: [[LAT0 - 38 / M_PER_LAT, LNG0], [LAT0 - 38 / M_PER_LAT, LNG0 + 320 / M_PER_LNG]], t: 'unclassified' };
  const roadGridParallel = M.buildRoadGrid([{ pts: course, t: 'track' }, parallelRoad], course, segGrid);
  assert.equal(roadGridParallel.segs.length, 1, 'only the separate parallel bypass segment should remain');

  const ptsDense = [
    pt(0, 0, 0), pt(40, -38, 10), pt(100, -38, 20), pt(160, -38, 30),
    pt(220, -38, 40), pt(280, -38, 50), pt(320, 0, 60), pt(360, 0, 70),
  ];
  const proj = { s: [0, 10, 10, 10, 10, 10, cum[32], cum[33]], d: [0, 38, 38, 38, 38, 38, 0, 0], cover };
  const denseRes = M.detectCuts(ptsDense, proj, course, cum, roadGridParallel);
  assert.equal(denseRes.cuts.length, 1);
  assert.equal(denseRes.cuts[0].roadFrac, 100);
  assert.equal(denseRes.cuts[0].conf, 'confirmed');

  // Diagonal bypass road whose endpoints sit on the course (0 m) but whose midpoint is 40 m off-course
  // must NOT be dropped (midpoint check preserves roads that leave and rejoin the course).
  const diagRoad = { pts: [[LAT0, LNG0], [LAT0 - 40 / M_PER_LAT, LNG0 + 160 / M_PER_LNG], [LAT0, LNG0 + 320 / M_PER_LNG]], t: 'unclassified' };
  const roadGridDiag = M.buildRoadGrid([{ pts: course, t: 'track' }, diagRoad], course, segGrid);
  assert.equal(roadGridDiag.segs.length, 2, 'diagonal bypass legs leaving/rejoining course must be kept');

  const ptsSparse = [
    pt(0, 0, 0), pt(80, -20, 20), pt(160, -40, 40), pt(240, -20, 60), pt(320, 0, 80), pt(360, 0, 95),
  ];
  const projSparse = { s: [0, 10, 10, 10, cum[32], cum[33]], d: [0, 20, 40, 20, 0, 0], cover };
  const sparseRes = M.detectCuts(ptsSparse, projSparse, course, cum, roadGridDiag);
  assert.equal(sparseRes.cuts.length, 1);
  assert.equal(sparseRes.cuts[0].roadFrac, 100);
  assert.equal(sparseRes.cuts[0].conf, 'probable');
});

test('multi-fix fast ride (>15 m/s pathSpeed, <=30 m/s progressSpeed) is kept while 2-fix burst and >30 m/s teleport stay rejected', () => {
  // 2,400 m U-shaped course arc bypassed by a 1,800 m straight road:
  // (0,0) -> (0,300) -> (1800,300) -> (1800,0) -> (2000,0)
  const course = [pt(0, 0), pt(0, 300), pt(1800, 300), pt(1800, 0), pt(2000, 0)].map(([a, b]) => [a, b]);
  const cum = M.courseCumulative(course);
  const segGrid = M.buildSegGrid(course);
  const roadGrid = M.buildRoadGrid(
    [{ pts: [[LAT0, LNG0], [LAT0, LNG0 + 2000 / M_PER_LNG]], t: 'secondary' }],
    course, segGrid
  );
  const cover = new Uint8Array([0, 0, 0, 1]);

  // 1) Multi-fix (5 fixes, 30 s cadence, 1800 m / 100 s = 18 m/s = 64.8 km/h; progressSpeed = 24 m/s <= 30 m/s) -> kept as probable.
  const ptsFast = [
    pt(0, 0, 0), pt(450, 0, 25), pt(900, 0, 50), pt(1350, 0, 75), pt(1800, 0, 100), pt(2000, 0, 120),
  ];
  const projFast = { s: [0, 0, 0, 0, cum[3], cum[4]], d: [0, 300, 300, 300, 0, 0], cover };
  const resFast = M.detectCuts(ptsFast, projFast, course, cum, roadGrid);
  assert.equal(resFast.cuts.length, 1);
  assert.equal(resFast.cuts[0].conf, 'probable');
  assert.ok(resFast.cuts[0].path / resFast.cuts[0].dur > M.CUT_MAX_PATH_SPEED);

  // 2) 2-fix timestamp-burst glitch (i1 - i0 === 1, 1800 m / 100 s = 18 m/s > 15 m/s) -> still rejected.
  const ptsBurst = [pt(0, 0, 0), pt(1800, 0, 100), pt(2000, 0, 120)];
  const projBurst = { s: [0, cum[3], cum[4]], d: [0, 0, 0], cover };
  const resBurst = M.detectCuts(ptsBurst, projBurst, course, cum, roadGrid);
  assert.equal(resBurst.cuts.length, 0);

  // 3) Multi-fix teleport exceeding progressSpeed > 30 m/s (2400 m / 60 s = 40 m/s) -> still rejected.
  const ptsTeleport = [
    pt(0, 0, 0), pt(600, 0, 20), pt(1200, 0, 40), pt(1800, 0, 60), pt(2000, 0, 80),
  ];
  const projTeleport = { s: [0, 0, 0, cum[3], cum[4]], d: [0, 300, 300, 0, 0], cover };
  const resTeleport = M.detectCuts(ptsTeleport, projTeleport, course, cum, roadGrid);
  assert.equal(resTeleport.cuts.length, 0);
});

test('postFinishCutoff and detectCuts block post-finish loop wraps without breaking pre-start standing or mid-race crossings', () => {
  const L = 100000;
  // 1) Late mid-course turn-on (like korba2024 #94) -> finish -> wrap into start quarter -> cutoff at wrap fix.
  const sMidStart = [24000, 40000, 70000, 99800, 99950, 200, 3000, 8000];
  assert.equal(M.postFinishCutoff(sMidStart, L), 5);

  // 2) Late turn-on in final quarter (>75%, below finishZone) -> finish -> wrap -> cutoff at wrap fix.
  const sLateQuarter = [80000, 90000, 99500, 150, 5000];
  assert.equal(M.postFinishCutoff(sLateQuarter, L), 3);

  // 3) Pre-start standing oscillating between s=0 and finish line (never entering [25%, finishZone)) -> no cutoff.
  const sPreStart = [0, 99900, 10, 99850, 50, 2000, 30000, 60000, 99900];
  assert.equal(M.postFinishCutoff(sPreStart, L), sPreStart.length);

  // 4) Mid-race crossing glitch before finishZone (like zs100 #105 at 94.7% -> 3% -> 94.8%) -> no cutoff.
  const sMidCross = [0, 30000, 70000, 94700, 3000, 94800, 99950];
  assert.equal(M.postFinishCutoff(sMidCross, L), sMidCross.length);

  // 5) Closed-loop finish-line re-entry after completing a genuine lap truncates post-finish fixes.
  const sClosedLoop = [10, 30000, 60000, 99900, 15, 4000, 8000];
  assert.equal(M.postFinishCutoff(sClosedLoop, L), 4);

  // 6) End-to-end detectCuts: rider starts mid-course, finishes, wraps to start, drives home fast across early gap -> 0 cuts.
  // 2,000 m course with an early uncovered 300 m U-bend at km 0..300 m.
  const course = [
    pt(0, 0), pt(0, 100), pt(100, 100), pt(100, 0), pt(900, 0), pt(1800, 0),
  ].map(([a, b]) => [a, b]);
  const cum = M.courseCumulative(course);
  const segGrid = M.buildSegGrid(course);
  const roadGrid = M.buildRoadGrid(
    [{ pts: [[LAT0, LNG0], [LAT0, LNG0 + 1800 / M_PER_LNG]], t: 'secondary' }],
    course, segGrid
  );
  const cover = new Uint8Array([0, 0, 0, 1, 1]); // early U-bend uncovered; rest covered
  // Rider starts at s=600 m (30%), rides to finish (s=2000 m), wraps to s=0, drives home across y=0 at 60 km/h.
  const ptsPost = [
    pt(400, 0, 0), pt(900, 0, 60), pt(1800, 0, 180),
    pt(0, 0, 210), pt(50, 0, 213), pt(100, 0, 216), pt(200, 0, 222),
  ];
  const projPost = {
    s: [600, 1100, cum[5], 0, 0, 300, 400],
    d: [0, 0, 0, 0, 100, 0, 0],
    cover,
  };
  assert.equal(M.detectCuts(ptsPost, projPost, course, cum, roadGrid).cuts.length, 0);
});

test('bracketFixes(..., end) stops forward scan and off-course i1 walkback strictly before end', () => {
  const s = [0, 95, 410, 420, 430, 500];
  const d = [2, 5, 80, 75, 60, 4];
  // Without end, i1 walks forward across off-course fixes 2..4 to fix 5.
  assert.deepEqual(M.bracketFixes(s, 100, 400, d), [1, 5]);
  // With end = 4 (post-finish wrap at fix 4), i1 walkback MUST stop at 3 (limit - 1).
  assert.deepEqual(M.bracketFixes(s, 100, 400, d, 4), [1, 3]);
  // With end = 2, i1 = 2 is at/past cutoff so gap cannot bracket.
  assert.equal(M.bracketFixes(s, 100, 400, d, 2), null);
});
