// Build the stratified rating queue for verifier.html?rating=1.
//
// Run: node scripts/build_rating_queue.mjs
// No dependencies. Uses the shared matching core in src/matching.js directly,
// so samples cannot drift from production behavior. Does NOT change any
// matching logic.
//
// Strata (target 150 unique samples, then ~15% blind re-rates interleaved).
// Two populations, per docs/review §7b (owner decision 2026-12-15):
//   corner-like  — plausible ridden shortcuts (chord < 500 m, saved <= arc,
//                  maxDt <= 120 s): the cases Layer 1/2 must judge.
//   control      — artefact-profile cuts (saved > arc, chord >= 500 m, or
//                  maxDt > 120 s): dropout/wrap/abandon situations the
//                  detector must NOT flag as cuts. Kept deliberately as
//                  regression controls — scripts/check_rating_regression.mjs
//                  verifies the detector still rejects them.
// Within corner-like: unbiased random 25 (picked FIRST from the full
// roadFrac >= 40 corner-like pool for an honest precision/FP-rate estimate) /
// probable 30 / uncertain 30 / artifact-boundary 20 / hotspot 15 / fill 5.
// Controls: 25 (split across active artefact subclasses). Total: 150 unique.
// Caps: max 2 samples per rider, max 30 per event. Deterministic: fixed
// sort keys + seeded mulberry32 (same PRNG as checks/reconstruct.test.mjs).
// Paired 1 s subset: SKIPPED — no 1 s uploads exist in the repo.
import { readFileSync, writeFileSync, mkdirSync } from 'fs';
import { createHash } from 'crypto';
import { createRequire } from 'module';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const matchingPath = join(root, 'src', 'matching.js');
const M = createRequire(import.meta.url)(matchingPath);
// Pin labels to the detector that produced them: any change to
// src/matching.js changes this hash, so a stale queue is detectable.
const detectorHash = createHash('sha256')
  .update(readFileSync(matchingPath)).digest('hex').slice(0, 16);

const EVENTS = [
  'zimowy_szwung_2026_50', 'zimowy_szwung_2026_100', 'zimowy_szwung_2026_150',
  'poznanska_korba_2023', 'poznanska_korba_2024', 'poznanska_korba_2025', 'poznanska_korba_2026',
  'pyra_trail_2026_150km', 'pyra_trail_2026_300km', 'brevet_niepodleglosci_2026_108',
];
const TAGS = {
  zimowy_szwung_2026_50: 'zs50', zimowy_szwung_2026_100: 'zs100', zimowy_szwung_2026_150: 'zs150',
  poznanska_korba_2023: 'korba2023', poznanska_korba_2024: 'korba2024',
  poznanska_korba_2025: 'korba2025', poznanska_korba_2026: 'korba2026',
  pyra_trail_2026_150km: 'pyra150', pyra_trail_2026_300km: 'pyra300',
  brevet_niepodleglosci_2026_108: 'brevet108',
};
const TARGETS = { random: 25, probable: 30, uncertain: 30, artifact: 20, hotspot: 15, fill: 5, control: 25 };
const TARGET_TOTAL = 150, MAX_PER_RIDER = 2, MAX_PER_EVENT = 30, RERATE_FRAC = 0.15;

function mulberry32(seed) {
  return function () {
    seed |= 0; seed = (seed + 0x6D2B79F5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const parseBundle = p => {
  const t = readFileSync(p, 'utf8');
  return JSON.parse(t.slice(t.indexOf('=') + 1).replace(/;\s*$/, ''));
};

// ---- collect every candidate cut with the real detector -------------------
const t0 = Date.now();
const pool = [];
for (const name of EVENTS) {
  const data = parseBundle(join(root, 'data', 'app', `${name}.js`));
  const roads = parseBundle(join(root, 'data', 'app', `${name}.roads.js`));
  const segGrid = M.buildSegGrid(data.course.points);
  const roadGrid = M.buildRoadGrid(roads, data.course.points, segGrid);
  const cum = M.courseCumulative(data.course.points);
  for (const rider of data.riders) {
    if (String(rider.bib) === '0') continue;   // synthetic "Upload GPX here"
    const proj = M.projectTrack(rider.points, data.course.points, cum, segGrid);
    const { cuts } = M.detectCuts(rider.points, proj, data.course.points, cum, roadGrid);
    for (const c of cuts) {
      pool.push({
        event: name, rider_bib: String(rider.bib), rider_name: rider.name,
        km: Math.round(c.km), arc: Math.round(c.arc), saved: Math.round(c.saved),
        depth: Math.round(c.depth), roadFrac: c.roadFrac, maxDt: Math.round(c.maxDt),
        conf: c.conf, kind: c.kind, beyondCorridor: !!c.beyondCorridor,
        path: Math.round(c.path), dur: Math.round(c.dur),
        chord: Math.round(c.chord),
        latlngs: c.latlngs.map(p => [p[0], p[1]]),
        chordCoords: c.chordCoords.map(p => [p[0], p[1]]),
        pathCoords: c.pathCoords.map(p => [p[0], p[1]]),
      });
    }
  }
  console.log(`${name}: pool so far ${pool.length}`);
}
console.log(`collected ${pool.length} candidate cuts in ${((Date.now() - t0) / 1000).toFixed(1)}s`);

// ---- stratified selection --------------------------------------------------
// Deterministic spread: within a stratum, round-robin across events while
// cycling through roadFrac/saved/depth bands, so no single event or band
// dominates. Caps (per-rider, per-event) and no-duplicate (event+rider+km)
// are enforced globally across strata.
const rnd = mulberry32(20261215);
const picked = [], pickedKeys = new Set(), riderCount = new Map(), eventCount = new Map();
const keyOf = c => `${c.event}|${c.rider_bib}|${c.km}`;
const riderKeyOf = c => `${c.event}|${c.rider_bib}`;
function tryPick(c, stratum) {
  const k = keyOf(c);
  if (pickedKeys.has(k)) return false;
  if ((riderCount.get(riderKeyOf(c)) || 0) >= MAX_PER_RIDER) return false;
  if ((eventCount.get(c.event) || 0) >= MAX_PER_EVENT) return false;
  pickedKeys.add(k);
  riderCount.set(riderKeyOf(c), (riderCount.get(riderKeyOf(c)) || 0) + 1);
  eventCount.set(c.event, (eventCount.get(c.event) || 0) + 1);
  picked.push({ ...c, stratum });
  return true;
}
const band = (v, edges) => edges.filter(e => v >= e).length;
function spreadPick(candidates, n, stratum, sortKey) {
  // bucket by event, sort each bucket by the stratum key, then round-robin
  // across events (largest buckets first) taking the next-best remaining cut
  const byEvent = new Map();
  for (const c of candidates) {
    if (!byEvent.has(c.event)) byEvent.set(c.event, []);
    byEvent.get(c.event).push(c);
  }
  for (const list of byEvent.values()) list.sort(sortKey);
  const order = [...byEvent.keys()].sort((a, b) =>
    byEvent.get(b).length - byEvent.get(a).length || a.localeCompare(b));
  let got = 0, progressed = true;
  while (got < n && progressed) {
    progressed = false;
    for (const ev of order) {
      if (got >= n) break;
      const list = byEvent.get(ev);
      while (list.length && !tryPick(list[0], stratum)) list.shift();
      if (list.length) { list.shift(); got++; progressed = true; }
    }
  }
  return got;
}
const tie = (a, b) => a.event.localeCompare(b.event) || a.rider_bib.localeCompare(b.rider_bib, undefined, { numeric: true }) || a.km - b.km;
const byDepthDesc = (a, b) => b.depth - a.depth || b.saved - a.saved || tie(a, b);
const bySavedDesc = (a, b) => b.saved - a.saved || b.depth - a.depth || tie(a, b);

// Populations (docs/review §7b): corner-like = plausible ridden shortcut;
// control = artefact-profile (dropout/wrap/abandon) the detector must reject.
const isCornerLike = c => c.chord < 500 && c.saved <= c.arc && c.maxDt <= 120;
const isControl = c => !isCornerLike(c);
const controlSub = c => c.saved > c.arc ? 'saved>arc'
  : c.chord >= 500 ? 'long-chord' : 'long-gap';

// 0) unbiased random: draw uniformly at random from the full flagged
//    corner-like pool (roadFrac >= 40) BEFORE deepest-first strata consume
//    the tails, giving an honest real-world precision/FP-rate estimate.
const randomPool = pool.filter(c => c.roadFrac >= 40 && isCornerLike(c)).sort(tie);
for (let i = randomPool.length - 1; i > 0; i--) {
  const j = Math.floor(rnd() * (i + 1));
  [randomPool[i], randomPool[j]] = [randomPool[j], randomPool[i]];
}
let randomGot = 0;
for (const c of randomPool) {
  if (randomGot >= TARGETS.random) break;
  if (tryPick(c, 'random')) randomGot++;
}

// 1) probable: roadFrac >= 80, corner-like — spread across bands
const probablePool = pool.filter(c => c.roadFrac >= 80 && isCornerLike(c));
spreadPick(probablePool, TARGETS.probable, 'probable', (a, b) =>
  band(b.roadFrac, [90, 95, 100]) - band(a.roadFrac, [90, 95, 100]) || byDepthDesc(a, b));
// 2) uncertain: 40 <= roadFrac < 80, corner-like — near-boundary + deep
const uncertainPool = pool.filter(c => c.roadFrac >= 40 && c.roadFrac < 80 && isCornerLike(c));
spreadPick(uncertainPool, TARGETS.uncertain, 'uncertain', (a, b) =>
  Math.abs(a.roadFrac - 60) - Math.abs(b.roadFrac - 60) || byDepthDesc(a, b));
// 3) artifact near the boundary: 20 <= roadFrac < 40, or depth >= 30 m, corner-like
const artifactPool = pool.filter(c => c.roadFrac < 40 && (c.roadFrac >= 20 || c.depth >= 30) && isCornerLike(c));
spreadPick(artifactPool, TARGETS.artifact, 'artifact', (a, b) =>
  b.depth - a.depth || Math.abs(a.roadFrac - 30) - Math.abs(b.roadFrac - 30) || tie(a, b));
// 4) hotspots: cluster corner-like probable+uncertain cuts by rounded km
//    (200 m arc) within an event; clusters with >= 5 distinct riders,
//    largest first, one sample per cluster (deepest cut in the cluster).
const clusters = new Map();
for (const c of pool) {
  if (c.roadFrac < 40 || !isCornerLike(c)) continue;
  const ck = `${c.event}|${Math.round(c.km / 200)}`;
  if (!clusters.has(ck)) clusters.set(ck, []);
  clusters.get(ck).push(c);
}
const hotspots = [...clusters.entries()]
  .map(([ck, list]) => ({ ck, list, riders: new Set(list.map(c => c.rider_bib)).size }))
  .filter(h => h.riders >= 5)
  .sort((a, b) => b.riders - a.riders || a.ck.localeCompare(b.ck));
let hotspotGot = 0;
for (const h of hotspots) {
  if (hotspotGot >= TARGETS.hotspot) break;
  const reps = h.list.slice().sort(byDepthDesc);
  for (const rep of reps) if (tryPick(rep, 'hotspot')) { hotspotGot++; break; }
}
// 5) fill: largest-depth corner-like uncertain cuts not yet picked
const fillPool = pool.filter(c => c.roadFrac >= 40 && c.roadFrac < 80 && isCornerLike(c)).sort(byDepthDesc);
let fillGot = 0;
for (const c of fillPool) {
  if (fillGot >= TARGETS.fill) break;
  if (tryPick(c, 'fill')) fillGot++;
}
// 6) controls: artefact-profile cuts, ~equal across active subclasses
//    (saved>arc / long-chord / long-gap) — regression controls.
const controlPool = pool.filter(isControl);
const activeSubs = ['saved>arc', 'long-chord', 'long-gap']
  .filter(sub => controlPool.some(c => controlSub(c) === sub));
let controlGot = 0;
for (let i = 0; i < activeSubs.length; i++) {
  const sub = activeSubs[i];
  const remaining = TARGETS.control - controlGot;
  const share = Math.ceil(remaining / (activeSubs.length - i));
  controlGot += spreadPick(controlPool.filter(c => controlSub(c) === sub), share, 'control', bySavedDesc);
}
// backfill any shortfall (e.g. a stratum exhausted by caps) with the deepest
// remaining corner-like cuts, so the total stays at target
if (picked.length < TARGET_TOTAL) {
  const rest = pool.filter(isCornerLike).sort(bySavedDesc);
  for (const c of rest) {
    if (picked.length >= TARGET_TOTAL) break;
    tryPick(c, 'fill');
  }
}

// ---- blind re-rates: duplicate ~15% with new ids (UI never reveals) -------
// Re-rates are interleaved into the shuffled queue (not appended), so the
// rater cannot tell where first pass ends; ideally rated days later.
const shuffled = picked.slice();
for (let i = shuffled.length - 1; i > 0; i--) {
  const j = Math.floor(rnd() * (i + 1));
  [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
}
const rerateSrc = shuffled.slice(0, Math.round(picked.length * RERATE_FRAC));
const queueOrder = [
  ...picked.map(c => ({ c, is_rerate: false })),
  ...rerateSrc.map(c => ({ c, is_rerate: true })),
];
for (let i = queueOrder.length - 1; i > 0; i--) {
  const j = Math.floor(rnd() * (i + 1));
  [queueOrder[i], queueOrder[j]] = [queueOrder[j], queueOrder[i]];
}

// ---- assemble + validate ---------------------------------------------------
// sample_id is a per-event counter in queue order; labels must be keyed on
// (event, bib, km, arc) — regenerating after a detector change renumbers ids.
const counters = new Map();
const samples = [];
function emit(c, isRerate) {
  const n = (counters.get(c.event) || 0) + 1;
  counters.set(c.event, n);
  samples.push({
    sample_id: `${TAGS[c.event]}-${String(n).padStart(3, '0')}`,
    event: c.event, rider_bib: c.rider_bib, rider_name: c.rider_name,
    is_rerate: !!isRerate, stratum: c.stratum,
    cut: {
      km: c.km, arc: c.arc, saved: c.saved, depth: c.depth,
      roadFrac: c.roadFrac, maxDt: c.maxDt, conf: c.conf,
      kind: c.kind, beyondCorridor: !!c.beyondCorridor,
      path: c.path, dur: c.dur, chord: c.chord,
      latlngs: c.latlngs, chordCoords: c.chordCoords, pathCoords: c.pathCoords,
    },
  });
}
for (const { c, is_rerate } of queueOrder) emit(c, is_rerate);

const errors = [];
const seen = new Set();
for (const s of samples) {
  if (!s.cut.latlngs?.length || !s.cut.chordCoords?.length || (s.cut.pathCoords?.length || 0) < 2) errors.push(`${s.sample_id}: empty geometry`);
  const k = `${s.event}|${s.rider_bib}|${s.cut.km}`;
  if (!s.is_rerate) {
    if (seen.has(k)) errors.push(`${s.sample_id}: duplicate ${k}`);
    seen.add(k);
  }
}
const unique = picked.length;
if (Math.abs(unique - TARGET_TOTAL) > TARGET_TOTAL * 0.1)
  errors.push(`unique samples ${unique} off target ${TARGET_TOTAL} by >10%`);
for (const [ev, n] of eventCount) if (n > MAX_PER_EVENT) errors.push(`${ev}: ${n} > cap ${MAX_PER_EVENT}`);
for (const [rk, n] of riderCount) if (n > MAX_PER_RIDER) errors.push(`${rk}: ${n} > cap ${MAX_PER_RIDER}`);
if (errors.length) { console.error('VALIDATION FAILED:\n' + errors.join('\n')); process.exit(1); }

mkdirSync(join(root, 'data', 'rating'), { recursive: true });
writeFileSync(join(root, 'data', 'rating', 'queue.json'), JSON.stringify({
  generated_at: new Date().toISOString(),
  generator: 'scripts/build_rating_queue.mjs',
  detector_hash: detectorHash,
  samples,
}, null, 1) + '\n');

// ---- summary ----------------------------------------------------------------
const countBy = (list, f) => { const m = {}; for (const x of list) m[f(x)] = (m[f(x)] || 0) + 1; return m; };
console.log('\n=== rating queue summary ===');
console.log(`unique samples: ${unique} (target ${TARGET_TOTAL}), re-rates: ${rerateSrc.length}, total in queue: ${samples.length}`);
console.log(`detector_hash: ${detectorHash}`);
console.log('per stratum:', JSON.stringify(countBy(picked, c => c.stratum)));
console.log('populations: corner-like', picked.filter(isCornerLike).length,
  '/ control', picked.filter(isControl).length,
  JSON.stringify(countBy(picked.filter(isControl), controlSub)));
console.log('per event:', JSON.stringify(countBy(picked, c => c.event)));
console.log('per conf:', JSON.stringify(countBy(picked, c => c.conf)));
console.log(`hotspot clusters found (>=5 riders): ${hotspots.length}; used: ${hotspotGot}`);
console.log('hotspots used:', hotspots.slice(0, hotspotGot).map(h => `${h.ck} (${h.riders} riders)`).join(', ') || '(none)');
console.log('paired 1 s subset: SKIPPED — no 1 s uploads exist in the repo (nothing fabricated)');
console.log(`wrote data/rating/queue.json (${samples.length} samples, geometry validated)`);
