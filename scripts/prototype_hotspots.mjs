// Layer-2 prototype: whole-event hotspot scan + course-audit classification
// (docs/review/2026-12-15 §7a/§7b). Reuses the real matching code extracted
// from verifier.html exactly like scripts/build_rating_queue.mjs (geometry
// block + CUT_* constants + courseCumulative..analyze). No matching logic is
// reimplemented here.
//
// Scans every event rider in chunks with progress, keeps ONLY corner-like
// cuts that survived Layer 0 (chord < 500 m, saved <= arc, maxDt <= 120 s),
// clusters them by event + rounded 200 m course-km bucket, and requires >=5
// distinct riders. The top 10 clusters are classified as:
//   dead-zone     — shared maxDt/dropout profile relative to rider cadence
//   turn/signage  — cadence-normal shared road geometry (bend straightline
//                   or mapped bypass; course/signage audit, not a verdict)
//   mixed/unclear — neither profile is clean
//
// Run: node scripts/prototype_hotspots.mjs [--out results.json]
//        [--events a,b] [--chunk 25]

import { readFileSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const arg = (name, dflt) => {
  const i = args.indexOf(name);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : dflt;
};
const outPath = arg('--out', join(tmpdir(), 'layer2-hotspot-results.json'));
const chunkSize = Math.max(1, Number(arg('--chunk', '25')) || 25);

const EVENTS = [
  'zimowy_szwung_2026_50', 'zimowy_szwung_2026_100', 'zimowy_szwung_2026_150',
  'poznanska_korba_2023', 'poznanska_korba_2024', 'poznanska_korba_2025', 'poznanska_korba_2026',
  'pyra_trail_2026_150km', 'pyra_trail_2026_300km', 'brevet_niepodleglosci_2026_108',
];
const wantedEvents = arg('--events', null);
const events = wantedEvents ? wantedEvents.split(',').map(s => s.trim()).filter(Boolean) : EVENTS;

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
const parseBundle = p => {
  const t = readFileSync(p, 'utf8');
  return JSON.parse(t.slice(t.indexOf('=') + 1).replace(/;\s*$/, ''));
};
const isCornerLike = c => c.chord < 500 && c.saved <= c.arc && c.maxDt <= 120;
const median = a => {
  if (!a.length) return null;
  const s = a.slice().sort((x, y) => x - y);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const mean = a => a.length ? a.reduce((x, y) => x + y, 0) / a.length : null;
const round = (x, n = 0) => x == null ? null : Number(x.toFixed(n));
const countBy = (arr, f) => { const m = {}; for (const x of arr) m[f(x)] = (m[f(x)] || 0) + 1; return m; };

// ---- whole-event scan ------------------------------------------------------
const all = [];
const t0 = Date.now();
for (const name of events) {
  const data = parseBundle(join(root, 'data', 'app', `${name}.js`));
  const roads = parseBundle(join(root, 'data', 'app', `${name}.roads.js`));
  M.setEvent(data);
  M.setRoadGrid(M.buildRoadGrid(roads));
  data.segGrid = M.buildSegGrid(data.course.points);
  M.courseCumulative();
  const riders = data.riders.filter(r => String(r.bib) !== '0');
  let kept = 0;
  for (let i = 0; i < riders.length; i += chunkSize) {
    const chunk = riders.slice(i, i + chunkSize);
    for (const rider of chunk) {
      const pts = rider.points;
      const dts = [];
      for (let k = 1; k < pts.length; k++) {
        const dt = pts[k][3] - pts[k - 1][3];
        if (dt > 0) dts.push(dt);
      }
      const riderCadence = median(dts);
      const proj = M.projectTrack(pts);
      const { cuts } = M.detectCuts(pts, proj);
      for (const c of cuts) {
        if (!isCornerLike(c)) continue;
        kept++;
        all.push({
          event: name, rider_bib: String(rider.bib), rider_name: rider.name,
          riderCadence,
          km: c.km, arc: c.arc, saved: c.saved, path: c.path, chord: c.chord,
          depth: c.depth, roadFrac: c.roadFrac, maxDt: c.maxDt, conf: c.conf,
          dur: c.dur, t0: c.t0,
          latlngs: c.latlngs,
          chordCoords: c.chordCoords,
        });
      }
    }
    process.stdout.write(`\r${name}: ${Math.min(i + chunkSize, riders.length)}/${riders.length} riders, ${kept} corner-like cuts`);
    await new Promise(resolve => setImmediate(resolve));
  }
  console.log('');
}
console.log(`scan complete: ${all.length} corner-like cuts in ${((Date.now() - t0) / 1000).toFixed(1)}s`);

// ---- clustering ------------------------------------------------------------
const clusters = new Map();
for (const c of all) {
  const bucket = Math.round(c.km / 200);
  const key = `${c.event}|${bucket}`;
  if (!clusters.has(key)) clusters.set(key, { key, event: c.event, bucket, cuts: [] });
  clusters.get(key).cuts.push(c);
}
const hot = [...clusters.values()].map(cl => {
  const riders = new Set(cl.cuts.map(c => c.rider_bib));
  const maxDts = cl.cuts.map(c => c.maxDt);
  const cadences = cl.cuts.map(c => c.riderCadence).filter(x => x != null);
  const gapRatio = cl.cuts.map(c => c.riderCadence ? c.maxDt / c.riderCadence : null).filter(x => x != null);
  const medMaxDt = median(maxDts);
  const medCadence = median(cadences);
  const medGapRatio = median(gapRatio);
  const medRoadFrac = median(cl.cuts.map(c => c.roadFrac));
  const medArc = median(cl.cuts.map(c => c.arc));
  const medPath = median(cl.cuts.map(c => c.path));
  const physicalRatio = medPath > 0 ? medArc / medPath : null;
  const dropoutShare = cl.cuts.filter(c => c.riderCadence && c.maxDt > 2.5 * c.riderCadence).length / cl.cuts.length;
  const cadenceNormalShare = cl.cuts.filter(c => c.riderCadence && c.maxDt <= Math.max(2 * c.riderCadence, c.riderCadence + 10)).length / cl.cuts.length;
  // Classification is deliberately simple and stated up front, not tuned on
  // labels. "turn/signage" covers shared non-dropout geometry: a mapped
  // bypass (roadFrac high) or a sparse-fix straightline of the same bend.
  // The subtype distinguishes a genuine shortcut (median ridden path meets
  // the 1.2 arc/path materiality ratio) from bracket-overshoot straightline
  // (arc/path < 1.2: the detector flagged it because arcJump overshot even
  // though the ridden path does not actually save 20%). Both are course-audit
  // findings, not individual cheat evidence.
  let classification, subtype, reason;
  if (medGapRatio != null && medGapRatio >= 2.5 && medMaxDt >= 30 && dropoutShare >= 0.5) {
    classification = 'dead-zone';
    subtype = 'shared tracker dropout';
    reason = `median maxDt/cadence=${round(medGapRatio, 1)}x, median maxDt=${medMaxDt}s, ${Math.round(dropoutShare * 100)}% of cuts >2.5x rider cadence`;
  } else if (cadenceNormalShare >= 0.5) {
    classification = 'turn/signage';
    subtype = medRoadFrac >= 80
      ? (physicalRatio >= 1.2 ? 'mapped bypass / junction' : 'straightlined bend / bracket overshoot')
      : medRoadFrac < 40 ? 'straightlined bend / sparse chord' : 'mixed road geometry';
    reason = `${Math.round(cadenceNormalShare * 100)}% cuts at normal cadence; median roadFrac=${medRoadFrac}%, median maxDt/cadence=${round(medGapRatio, 1)}x, arc/path=${round(physicalRatio, 2)}`;
  } else {
    classification = 'mixed/unclear';
    subtype = 'neither profile dominates';
    reason = `median maxDt/cadence=${round(medGapRatio, 1)}x, cadence-normal=${Math.round(cadenceNormalShare * 100)}%, roadFrac=${medRoadFrac}%`;
  }
  const first = cl.cuts[0];
  return {
    ...cl,
    riders: riders.size,
    cuts: cl.cuts.length,
    centerKm: cl.bucket * 200,
    lat: first.latlngs[0][0], lng: first.latlngs[0][1],
    medArc,
    medSaved: median(cl.cuts.map(c => c.saved)),
    medPath,
    physicalRatio,
    medChord: median(cl.cuts.map(c => c.chord)),
    medDepth: median(cl.cuts.map(c => c.depth)),
    medRoadFrac,
    medMaxDt,
    medCadence,
    medGapRatio,
    dropoutShare,
    cadenceNormalShare,
    conf: countBy(cl.cuts, c => c.conf),
    classification, subtype, reason,
  };
}).filter(cl => cl.riders >= 5)
  .sort((a, b) => b.riders - a.riders || b.cuts - a.cuts || a.key.localeCompare(b.key));

const top10 = hot.slice(0, 10).map(cl => {
  const members = all.filter(c => c.event === cl.event && Math.round(c.km / 200) === cl.bucket);
  return {
    ...cl,
    members: members
      .slice()
      .sort((a, b) => b.maxDt - a.maxDt || a.rider_bib.localeCompare(b.rider_bib, undefined, { numeric: true }))
      .map(c => ({
        rider_bib: c.rider_bib, rider_name: c.rider_name, conf: c.conf,
        km: Math.round(c.km), arc: Math.round(c.arc), saved: Math.round(c.saved),
        path: Math.round(c.path), chord: Math.round(c.chord), depth: Math.round(c.depth),
        roadFrac: c.roadFrac, maxDt: c.maxDt, riderCadence: c.riderCadence,
        gapRatio: c.riderCadence ? Number((c.maxDt / c.riderCadence).toFixed(1)) : null,
      })),
  };
});

writeFileSync(outPath, JSON.stringify({
  generated_at: new Date().toISOString(),
  corner_like_rule: 'chord < 500 && saved <= arc && maxDt <= 120 (post Layer-0)',
  clusters_found: hot.length,
  // Compact index of every cluster (including <5 riders is intentionally
  // absent: the Layer-2 contract is >=5 distinct riders). Used to attach
  // "N other riders" to the partially labeled samples.
  clusters: hot.map(cl => ({
    key: cl.key, event: cl.event, bucket: cl.bucket, centerKm: cl.centerKm,
    riders: cl.riders, cuts: cl.cuts, classification: cl.classification,
    subtype: cl.subtype, medRoadFrac: cl.medRoadFrac, medMaxDt: cl.medMaxDt,
    medCadence: cl.medCadence, medGapRatio: cl.medGapRatio, medArc: cl.medArc,
    medPath: cl.medPath, physicalRatio: cl.physicalRatio,
  })),
  top10,
}, null, 1) + '\n');
console.log(`wrote ${outPath}: ${hot.length} clusters with >=5 riders; top10 by distinct riders`);

console.log('\n=== top 10 hotspot clusters ===');
for (const [i, cl] of top10.entries()) {
  console.log(`\n#${i + 1} ${cl.event} @ ${(cl.centerKm / 1000).toFixed(1)} km bucket (${cl.lat.toFixed(5)},${cl.lng.toFixed(5)})`);
  console.log(`  riders=${cl.riders} cuts=${cl.cuts} conf=${JSON.stringify(cl.conf)}`);
  console.log(`  arc=${cl.medArc}m saved=${cl.medSaved}m path=${cl.medPath}m chord=${cl.medChord}m depth=${cl.medDepth}m roadFrac=${cl.medRoadFrac}%`);
  console.log(`  maxDt=${cl.medMaxDt}s riderCadence=${cl.medCadence}s gapRatio=${round(cl.medGapRatio, 1)}x dropoutShare=${Math.round(cl.dropoutShare * 100)}% cadenceNormal=${Math.round(cl.cadenceNormalShare * 100)}%`);
  console.log(`  => ${cl.classification} / ${cl.subtype}`);
  console.log(`     ${cl.reason}`);
}
console.log('\nClassification counts (all clusters):', JSON.stringify(countBy(hot, c => c.classification)));