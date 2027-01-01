// Regression check: run the CURRENT detector over every labeled rating
// sample and report where its verdict disagrees with the human label.
//
// Run: node scripts/check_rating_regression.mjs [path/to/ratings.json ...]
// Default paths (when invoked with no arguments): all
// data/rating/ratings-*-pinned.json files sorted deterministically (falls back
// to ~/Desktop/rating-export.json or ~/Downloads/rating-export.json if none
// exist).
// No dependencies. Uses the shared matching core in src/matching.js directly.
//
// Refuses unpinned (sample_id-only) exports when detector_hash is missing or
// does not match data/rating/queue.json, preventing silent joins against a
// renumbered queue. Self-contained pinned records (carrying event, rider_bib,
// km, arc, and cut snapshot) work across queue rebuilds.
//
// Exit code 1 if any of three hard regression gates fail:
//   1. Any CONTROL sample (artefact-profile: saved>arc / chord>=500m /
//      maxDt>120s) is flagged as non-artifact (probable/confirmed/uncertain).
//   2. Any non-control Clear cut sample is missed or downgraded below
//      confirmed/probable (i.e. not flagged, artifact, or uncertain).
//   3. Any verge-drift sample (population === 'verge-drift') is flagged as
//      non-artifact (probable/confirmed/uncertain).
// Other corner-like disagreements (Rode course / Ambiguous) are reported as
// tuning signal, not failures.
import { readFileSync, existsSync, readdirSync } from 'fs';
import { createRequire } from 'module';
import { homedir } from 'os';
import { basename, dirname, join } from 'path';
import { fileURLToPath } from 'url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const M = createRequire(import.meta.url)(join(root, 'src', 'matching.js'));

const parseBundle = p => {
  const t = readFileSync(p, 'utf8');
  return JSON.parse(t.slice(t.indexOf('=') + 1).replace(/;\s*$/, ''));
};
const queue = JSON.parse(readFileSync(join(root, 'data', 'rating', 'queue.json'), 'utf8'));
function defaultExportPaths() {
  const ratingDir = join(root, 'data', 'rating');
  if (existsSync(ratingDir)) {
    const pinned = readdirSync(ratingDir)
      .filter(f => /^ratings-.*-pinned\.json$/.test(f))
      .sort()
      .map(f => join(ratingDir, f));
    if (pinned.length) return pinned;
  }
  const fallback = [
    join(homedir(), 'Desktop', 'rating-export.json'),
    join(homedir(), 'Downloads', 'rating-export.json'),
  ].find(p => existsSync(p));
  return fallback ? [fallback] : [];
}
const exportPaths = process.argv.length > 2 ? process.argv.slice(2) : defaultExportPaths();
if (!exportPaths.length) { console.error('no rating export found (pass path as argument)'); process.exit(1); }

console.log(`queue detector_hash: ${queue.detector_hash}`);

const hasPin = r => !!(r && r.event && r.rider_bib != null && r.km != null && r.arc != null);

// Match ratings to samples:
// 1. Self-contained pinned record (has pin + cut snapshot) works directly without
//    relying on queue.json sample_ids (survives queue rebuilds).
// 2. Pinned record without embedded cut snapshot matches queue.json by (event, bib, km, arc).
// 3. Unpinned (sample_id-only) record is ONLY allowed when exp.detector_hash matches queue.json;
//    otherwise abort so we never silently score scrambled sample_ids.
const byPin = new Map(queue.samples.map(s => [`${s.event}|${s.rider_bib}|${s.cut.km}|${s.cut.arc}`, s]));
const byId = new Map(queue.samples.map(s => [s.sample_id, s]));
const files = [];
const allLabeled = [];
for (const exportPath of exportPaths) {
  const exp = JSON.parse(readFileSync(exportPath, 'utf8'));
  const ratings = exp.ratings || [];
  console.log(`export: ${exportPath} (${ratings.length} ratings, detector_hash=${exp.detector_hash || 'none'})`);
  const hashMatchesQueue = !!(exp.detector_hash && queue.detector_hash && exp.detector_hash === queue.detector_hash);
  const labeled = [];
  let unmatched = 0;
  const unpinnedBlocked = [];
  for (const r of ratings) {
    if (hasPin(r) && r.cut) {
      labeled.push({
        r,
        s: {
          sample_id: r.sample_id, event: r.event, rider_bib: String(r.rider_bib),
          population: r.population || null, stratum: r.stratum || null, cut: r.cut,
        },
      });
      continue;
    }
    if (hasPin(r)) {
      const s = byPin.get(`${r.event}|${r.rider_bib}|${r.km}|${r.arc}`);
      if (s) { labeled.push({ r, s }); continue; }
      unmatched++;
      continue;
    }
    if (!hashMatchesQueue) {
      unpinnedBlocked.push(r.sample_id || '(missing sample_id)');
      continue;
    }
    const s = byId.get(r.sample_id);
    if (!s) { unmatched++; continue; }
    labeled.push({ r, s });
  }
  if (unpinnedBlocked.length) {
    console.error(
      `FAIL: ${unpinnedBlocked.length} unpinned (sample_id-only) rating(s) in ${exportPath} cannot be matched safely ` +
      `because export detector_hash (${exp.detector_hash || 'missing'}) != queue detector_hash (${queue.detector_hash}). ` +
      `Use a pinned export (with event/rider_bib/km/arc) or data/rating/ratings-*-pinned.json.`
    );
    process.exit(1);
  }
  console.log(`  matched ${labeled.length} ratings (${unmatched} unmatched)`);
  files.push({ exportPath, labeled });
  allLabeled.push(...labeled);
}

// Run the current detector only for needed event/rider pairs, cache cuts by rider.
const bibsByEvent = new Map();
for (const { s } of allLabeled) {
  let bibs = bibsByEvent.get(s.event);
  if (!bibs) { bibs = new Set(); bibsByEvent.set(s.event, bibs); }
  bibs.add(String(s.rider_bib));
}
const cutsByRider = new Map();
for (const [name, neededBibs] of bibsByEvent) {
  const data = parseBundle(join(root, 'data', 'app', `${name}.js`));
  const roads = parseBundle(join(root, 'data', 'app', `${name}.roads.js`));
  const segGrid = M.buildSegGrid(data.course.points);
  const roadGrid = M.buildRoadGrid(roads, data.course.points, segGrid);
  const cum = M.courseCumulative(data.course.points);
  for (const rider of data.riders) {
    const bib = String(rider.bib);
    if (bib === '0' || !neededBibs.has(bib)) continue;
    const proj = M.projectTrack(rider.points, data.course.points, cum, segGrid);
    const { cuts } = M.detectCuts(rider.points, proj, data.course.points, cum, roadGrid);
    cutsByRider.set(`${name}|${bib}`, cuts);
  }
}

const isControl = s => s.population ? s.population === 'control'
  : s.stratum ? s.stratum === 'control'
  : (s.cut.saved > s.cut.arc || s.cut.chord >= 500 || s.cut.maxDt > 120);
let controlRegressions = 0, clearCutRegressions = 0, clearCutTotal = 0, vergeDriftRegressions = 0, cornerDisagreements = 0;
for (const { exportPath, labeled } of files) {
  console.log(`\n--- ${basename(exportPath)} (${labeled.length} ratings) ---`);
  for (const { r, s } of labeled) {
    const cuts = cutsByRider.get(`${s.event}|${s.rider_bib}`) || [];
    const near = cuts.filter(c => Math.abs(Math.round(c.km) - s.cut.km) <= 200);
    near.sort((a, b) =>
      (Math.abs(Math.round(a.km) - s.cut.km) + Math.abs(Math.round(a.arc) - s.cut.arc)) -
      (Math.abs(Math.round(b.km) - s.cut.km) + Math.abs(Math.round(b.arc) - s.cut.arc))
    );
    const hit = near[0] || null;
    const verdict = hit ? hit.conf : 'not flagged';
    const control = isControl(s);
    const vergeDrift = s.population === 'verge-drift';
    const flagged = !!(hit && hit.conf !== 'artifact');
    const popTag = s.population || (control ? 'control' : 'corner');
    let note = '';
    if (control && flagged) {
      controlRegressions++;
      note = '  <-- CONTROL REGRESSION';
    } else if (vergeDrift && flagged) {
      vergeDriftRegressions++;
      note = '  <-- VERGE-DRIFT REGRESSION';
    } else if (!control && r.label === 'Clear cut') {
      clearCutTotal++;
      if (!(hit && (hit.conf === 'confirmed' || hit.conf === 'probable'))) {
        clearCutRegressions++;
        note = '  <-- CLEAR CUT REGRESSION';
      }
    } else if (!control && !vergeDrift && r.label === 'Rode course' && flagged) {
      cornerDisagreements++;
      note = '  <-- corner-like rode-course now flagged';
    }
    console.log(`${s.sample_id} [${popTag}] label="${r.label}" detector=${verdict} (snapshot conf=${s.cut.conf})${note}`);
  }
}
const clearCutHit = clearCutTotal - clearCutRegressions;
console.log(
  `\ntotal: ${allLabeled.length} ratings across ${files.length} file(s), ` +
  `control regressions: ${controlRegressions}, ` +
  `clear-cut misses: ${clearCutRegressions} (${clearCutHit}/${clearCutTotal} confirmed/probable), ` +
  `verge-drift regressions: ${vergeDriftRegressions}, ` +
  `corner-like disagreements: ${cornerDisagreements}`
);
if (controlRegressions || clearCutRegressions || vergeDriftRegressions) {
  const reasons = [];
  if (controlRegressions) reasons.push(`${controlRegressions} control regression(s)`);
  if (clearCutRegressions) reasons.push(`${clearCutRegressions} clear-cut miss(es)`);
  if (vergeDriftRegressions) reasons.push(`${vergeDriftRegressions} verge-drift regression(s)`);
  console.error(`FAIL: ${reasons.join(', ')}`);
  process.exit(1);
}
console.log('PASS: 0 control regressions, all Clear cuts confirmed/probable, 0 verge-drift regressions');
