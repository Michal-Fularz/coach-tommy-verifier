// Cadence calibration: what does detectCuts() do to the same ride at
// 5 s (native ZS 2026 platform data) vs downsampled 30 s / 60 s?
//
// Run: node scripts/calibrate_downsample.mjs
// No dependencies. Reuses the real matching code extracted from
// verifier.html (same pattern as checks/reconstruct.test.mjs and
// scripts/build_rating_queue.mjs). This is the paired-subset measurement
// from docs/review §6.1/§7b using data already in the repo: the 5 s result
// is the reference; downsampling every 6th / 12th fix simulates the 30 s /
// 60 s platform cadences of the other events.
//
// Reports per cadence: cut counts by confidence, how many reference cuts
// vanish, how many new flags appear (false flags vs the 5 s reference),
// and the artefact profile of the new flags (saved>arc, chord>500m,
// maxDt>120s). Matching between cadences is by (rider, km within 200 m).
import { readFileSync } from 'fs';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const html = readFileSync(join(root, 'verifier.html'), 'utf8');
const g0 = html.indexOf('const R = 6371000'), g1 = html.indexOf('const map = L.map');
const c0 = html.indexOf('const CUT_MIN_ARC'), c1 = html.indexOf('// riders with an uploaded');
const m0 = html.indexOf('function courseCumulative'), m1 = html.indexOf('const legendControl');
if (g0 < 0 || g1 <= g0 || c0 < 0 || c1 <= c0 || m0 < 0 || m1 <= m0) {
  console.error('cannot locate matching code in verifier.html'); process.exit(1);
}
const code = html.slice(g0, g1) + '\n' + html.slice(c0, c1) +
  '\nlet event = null, cum = null;\n' + html.slice(m0, m1) +
  '\nreturn { buildSegGrid, buildRoadGrid, courseCumulative, projectTrack, detectCuts,' +
  ' setEvent(e) { event = e; }, setRoadGrid(r) { roadGrid = r; } };';
const M = new Function(code)();

const EVENTS = ['zimowy_szwung_2026_50', 'zimowy_szwung_2026_100', 'zimowy_szwung_2026_150'];
const CADENCES = [
  { name: '5s (native)', step: 1 },
  { name: '30s (every 6th)', step: 6 },
  { name: '60s (every 12th)', step: 12 },
];
const parseBundle = p => {
  const t = readFileSync(p, 'utf8');
  return JSON.parse(t.slice(t.indexOf('=') + 1).replace(/;\s*$/, ''));
};
const countBy = (list, f) => { const m = {}; for (const x of list) m[f(x)] = (m[f(x)] || 0) + 1; return m; };

for (const name of EVENTS) {
  const data = parseBundle(join(root, 'data', 'app', `${name}.js`));
  const roads = parseBundle(join(root, 'data', 'app', `${name}.roads.js`));
  M.setEvent(data);
  M.setRoadGrid(M.buildRoadGrid(roads));
  data.segGrid = M.buildSegGrid(data.course.points);
  M.courseCumulative();
  const riders = data.riders.filter(r => String(r.bib) !== '0');
  console.log(`\n=== ${name} (${riders.length} riders) ===`);

  const byCadence = new Map();
  for (const cad of CADENCES) {
    const all = [];
    for (const rider of riders) {
      const pts = cad.step === 1 ? rider.points : rider.points.filter((_, i) => i % cad.step === 0);
      const proj = M.projectTrack(pts);
      const { cuts } = M.detectCuts(pts, proj);
      for (const c of cuts) all.push({ bib: String(rider.bib), km: c.km, conf: c.conf, saved: c.saved, arc: c.arc, chord: c.chord, maxDt: c.maxDt });
    }
    byCadence.set(cad.name, all);
    console.log(`${cad.name}: ${all.length} cuts ${JSON.stringify(countBy(all, c => c.conf))}`);
  }

  const ref = byCadence.get('5s (native)');
  const refKeys = new Set(ref.map(c => `${c.bib}|${Math.round(c.km / 200)}`));
  for (const cad of CADENCES.slice(1)) {
    const got = byCadence.get(cad.name);
    const gotKeys = new Set(got.map(c => `${c.bib}|${Math.round(c.km / 200)}`));
    const vanished = ref.filter(c => !gotKeys.has(`${c.bib}|${Math.round(c.km / 200)}`));
    const fresh = got.filter(c => !refKeys.has(`${c.bib}|${Math.round(c.km / 200)}`));
    console.log(` ${cad.name} vs 5s reference: ${vanished.length} reference cuts vanished, ${fresh.length} new flags`);
    console.log(`   new flags by conf: ${JSON.stringify(countBy(fresh, c => c.conf))}`);
    console.log(`   new flags saved>arc: ${fresh.filter(c => c.saved > c.arc).length}, chord>500m: ${fresh.filter(c => c.chord > 500).length}, maxDt>120s: ${fresh.filter(c => c.maxDt > 120).length}`);
    console.log(`   vanished by conf: ${JSON.stringify(countBy(vanished, c => c.conf))}`);
  }
}
console.log('\nNote: 5 s is a reference, not ground truth — it shares the same');
console.log('detector and roads bundle. It measures cadence sensitivity only.');
