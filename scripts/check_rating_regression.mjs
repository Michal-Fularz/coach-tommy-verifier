// Regression check: run the CURRENT detector over every labeled rating
// sample and report where its verdict disagrees with the human label.
//
// Run: node scripts/check_rating_regression.mjs [path/to/rating-export.json]
// Default export path: ~/Desktop/rating-export.json (falls back to
// ~/Downloads/rating-export.json). No dependencies. Reuses the real
// matching code extracted from verifier.html (same pattern as
// checks/reconstruct.test.mjs). Exit code 1 if any CONTROL sample
// (artefact-profile: saved>arc / chord>=500m / maxDt>120s in the queue)
// is flagged again as probable/confirmed/uncertain — those are the
// regression controls from docs/review §7b. Corner-like disagreements
// are reported as tuning signal, not failures (yet).
import { readFileSync, existsSync } from 'fs';
import { homedir } from 'os';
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

const parseBundle = p => {
  const t = readFileSync(p, 'utf8');
  return JSON.parse(t.slice(t.indexOf('=') + 1).replace(/;\s*$/, ''));
};
const queue = JSON.parse(readFileSync(join(root, 'data', 'rating', 'queue.json'), 'utf8'));
const exportPath = process.argv[2] ||
  [join(homedir(), 'Desktop', 'rating-export.json'),
   join(homedir(), 'Downloads', 'rating-export.json')].find(p => existsSync(p));
if (!exportPath) { console.error('no rating export found (pass path as argument)'); process.exit(1); }
const exp = JSON.parse(readFileSync(exportPath, 'utf8'));
const ratings = exp.ratings || [];
console.log(`queue detector_hash: ${queue.detector_hash}`);
console.log(`export: ${exportPath} (${ratings.length} ratings)`);

// Match ratings to queue samples: prefer the pinned (event, bib, km, arc),
// fall back to sample_id for pre-pinning exports.
const byPin = new Map(queue.samples.map(s => [`${s.event}|${s.rider_bib}|${s.cut.km}|${s.cut.arc}`, s]));
const byId = new Map(queue.samples.map(s => [s.sample_id, s]));
const labeled = [];
let unmatched = 0;
for (const r of ratings) {
  const s = (r.event ? byPin.get(`${r.event}|${r.rider_bib}|${r.km}|${r.arc}`) : null) || byId.get(r.sample_id);
  if (!s) { unmatched++; continue; }
  labeled.push({ r, s });
}
console.log(`matched ${labeled.length} ratings to queue samples (${unmatched} unmatched)`);

// Run the current detector per needed event/rider, cache cuts by rider.
const eventsNeeded = [...new Set(labeled.map(x => x.s.event))];
const cutsByRider = new Map();
for (const name of eventsNeeded) {
  const data = parseBundle(join(root, 'data', 'app', `${name}.js`));
  const roads = parseBundle(join(root, 'data', 'app', `${name}.roads.js`));
  M.setEvent(data);
  M.setRoadGrid(M.buildRoadGrid(roads));
  data.segGrid = M.buildSegGrid(data.course.points);
  M.courseCumulative();
  for (const rider of data.riders) {
    if (String(rider.bib) === '0') continue;
    const proj = M.projectTrack(rider.points);
    const { cuts } = M.detectCuts(rider.points, proj);
    cutsByRider.set(`${name}|${rider.bib}`, cuts);
  }
}

const isControl = s => s.cut.saved > s.cut.arc || s.cut.chord >= 500 || s.cut.maxDt > 120;
let controlRegressions = 0, cornerDisagreements = 0;
console.log('\n--- per-sample verdict vs label ---');
for (const { r, s } of labeled) {
  const cuts = cutsByRider.get(`${s.event}|${s.rider_bib}`) || [];
  const hit = cuts.find(c => Math.abs(Math.round(c.km) - s.cut.km) <= 200);
  const verdict = hit ? hit.conf : 'not flagged';
  const control = isControl(s);
  const flagged = hit && hit.conf !== 'artifact';
  let note = '';
  if (control && flagged) { controlRegressions++; note = '  <-- CONTROL REGRESSION'; }
  else if (!control && r.label === 'Clear cut' && !hit) { cornerDisagreements++; note = '  <-- corner-like clear cut no longer flagged'; }
  else if (!control && r.label === 'Rode course' && flagged) { cornerDisagreements++; note = '  <-- corner-like rode-course now flagged'; }
  console.log(`${s.sample_id} [${control ? 'control' : 'corner'}] label="${r.label}" detector=${verdict} (queue conf=${s.cut.conf})${note}`);
}
console.log(`\ncontrol regressions: ${controlRegressions}, corner-like disagreements: ${cornerDisagreements}`);
if (controlRegressions) { console.error('FAIL: control samples flagged again'); process.exit(1); }
console.log('PASS: no control regressions');
