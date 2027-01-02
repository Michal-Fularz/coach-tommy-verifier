// Focused contract tests for verifier.html rating mode (?rating=1).
// Run: node --test checks/rating.test.mjs
// Covers the blinding contract for Layer-0-rejected fallback cuts,
// save/export/import preservation of `revealed`, detector_hash mismatch
// warning, loading guard, and post-reveal live-vs-queued drift notes.
import { readFileSync, writeFileSync, unlinkSync } from 'fs';
import { execFileSync } from 'child_process';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const html = readFileSync(join(root, 'verifier.html'), 'utf8');
const m = html.match(/<script>\n("use strict";[\s\S]*)<\/script>/);
if (!m) { console.error('cannot locate main inline script in verifier.html'); process.exit(1); }
const APP_CODE = m[1];
const MATCHING = readFileSync(join(root, 'src', 'matching.js'), 'utf8');
const TRIAGE = readFileSync(join(root, 'src', 'triage.js'), 'utf8');

function makeEl(tag = 'div') {
  return {
    tag, textContent: '', innerHTML: '', value: '', hidden: false,
    className: '', style: {}, dataset: {}, children: [],
    classList: { add() {}, remove() {}, toggle() {} },
    appendChild(c) { this.children.push(c); return c; },
    append(...cs) { this.children.push(...cs); },
    replaceChildren(...cs) { this.children = cs; },
    remove() {}, click() {}, addEventListener() {},
  };
}

function makeRatingSandbox() {
  const storage = new Map();
  const polylines = [];
  const byId = new Map();
  const getEl = id => { if (!byId.has(id)) byId.set(id, makeEl()); return byId.get(id); };
  const sandbox = {
    console, setTimeout: () => 0, clearTimeout,
    URLSearchParams,
    location: { search: '?rating=1', hostname: 'localhost' },
    URL: { createObjectURL: () => 'blob:mock', revokeObjectURL() {} },
    Blob: class { constructor(parts) { this.text = parts.join(''); } },
    window: {
      innerWidth: 1024,
      localStorage: {
        getItem: k => storage.has(k) ? storage.get(k) : null,
        setItem: (k, v) => storage.set(k, v),
      },
    },
    document: {
      head: { appendChild() {} },
      body: makeEl('body'),
      activeElement: null,
      getElementById: getEl,
      querySelectorAll: () => [],
      addEventListener() {},
      createElement: tag => makeEl(tag),
      createTextNode: txt => txt,
    },
    fetch: () => new Promise(() => {}), // keep initRating from auto-fetching
    L: {
      map: () => ({ addLayer() {}, setView() {}, fitBounds() {}, flyToBounds() {}, once() {}, on() {}, getZoom: () => 15, invalidateSize() {} }),
      control: Object.assign(() => ({ addTo() {} }), { zoom: () => ({ addTo() {} }) }),
      tileLayer: () => ({ addTo() {} }),
      layerGroup: () => ({ addTo() { return this; }, clearLayers() {} }),
      polyline: (coords, opts) => {
        const layer = {
          coords, opts, popup: null,
          addTo() { polylines.push(this); return this; },
          bindPopup(txt) { this.popup = txt; return this; },
          bindTooltip() { return this; },
          getBounds: () => ({}),
        };
        return layer;
      },
      DomUtil: { create: tag => makeEl(tag) },
    },
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(MATCHING, sandbox);
  vm.runInContext(TRIAGE, sandbox);
  vm.runInContext(APP_CODE, sandbox);
  return {
    sb: sandbox, storage, polylines, getEl,
    setState(st) { sandbox.__st = st; vm.runInContext('ratingState = __st;', sandbox); },
    patchState(p) { sandbox.__p = p; vm.runInContext('Object.assign(ratingState, __p);', sandbox); },
  };
}

const SAMPLE = {
  sample_id: 'pyra300-003',
  event: 'pyra_trail_2026_300km',
  rider_bib: '307',
  rider_name: 'Test Rider',
  is_rerate: false,
  cut: {
    km: 127522, arc: 180078, saved: 314429, depth: 111256,
    roadFrac: 100, maxDt: 30, conf: 'probable', path: 191, dur: 30,
    chord: 191, latlngs: [[52.6, 16.1], [52.65, 16.12]],
    chordCoords: [[52.6, 16.1], [52.601, 16.101]],
  },
};

test('blind fallback rendering and #ratingFacts leak no live-detector status', () => {
  const { sb, polylines, getEl, setState, patchState } = makeRatingSandbox();
  setState({ samples: [SAMPLE], idx: 0, revealed: false, loading: false, targetCut: SAMPLE.cut, liveCut: null, detectorHash: 'abc123' });
  vm.runInContext('drawRatingFallback(ratingState.samples[0]); renderRatingPanel();', sb);
  const arc = polylines[0];
  assert.equal(arc.opts.dashArray, undefined, 'blind fallback must not be dashed');
  assert.doesNotMatch(arc.popup, /not flagged|current detector|live detector/i);
  assert.doesNotMatch(getEl('ratingFacts').textContent, /not flagged|current detector|live detector/i);

  // Post-reveal: mismatch wording is shown cleanly.
  polylines.length = 0;
  patchState({ revealed: true });
  vm.runInContext('saveRating({ label: "Clear cut" }); drawRatingFallback(ratingState.samples[0]); renderRatingPanel();', sb);
  assert.equal(polylines[0].opts.dashArray, '5 4');
  assert.match(polylines[0].popup, /no longer flagged by current detector/i);
  assert.match(getEl('ratingFacts').textContent, /not flagged by current detector/i);
  assert.match(getEl('ratingReveal').textContent, /no longer flagged by live detector/i);
});

test('saveRating/importRatings preserve revealed=false and warn on detector_hash mismatch', async () => {
  const { sb, storage, getEl, setState } = makeRatingSandbox();
  setState({ samples: [SAMPLE], idx: 0, revealed: false, loading: false, targetCut: SAMPLE.cut, liveCut: SAMPLE.cut, detectorHash: 'livehash1' });

  // Save unrevealed label: stored record must explicitly have revealed: false.
  vm.runInContext('saveRating({ label: "Rode course" });', sb);
  const saved = JSON.parse(storage.get('verifier.rating.v1.pyra300-003'));
  assert.equal(saved.revealed, false);

  // Import an unrevealed export (missing revealed) with mismatched hash.
  sb.showRatingSample = () => {};
  const payload = JSON.stringify({
    detector_hash: 'oldhash9',
    ratings: [{
      sample_id: SAMPLE.sample_id, event: SAMPLE.event, rider_bib: SAMPLE.rider_bib,
      km: SAMPLE.cut.km, arc: SAMPLE.cut.arc, label: 'Rode course', tags: [], note: '',
    }],
  });
  await new Promise(resolve => {
    sb.importRatings({ text: () => Promise.resolve(payload) });
    Promise.resolve().then(() => Promise.resolve().then(resolve));
  });
  const afterMissing = JSON.parse(storage.get('verifier.rating.v1.pyra300-003'));
  assert.equal(afterMissing.revealed, false, 'missing revealed must import as false, not lock sample');
  assert.match(getEl('ratingImportStatus').textContent, /detector_hash mismatch/i);

  // Explicit revealed: true must stay true.
  const payloadRev = JSON.stringify({
    detector_hash: 'livehash1',
    ratings: [{
      sample_id: SAMPLE.sample_id, event: SAMPLE.event, rider_bib: SAMPLE.rider_bib,
      km: SAMPLE.cut.km, arc: SAMPLE.cut.arc, label: 'Clear cut', revealed: true,
    }],
  });
  await new Promise(resolve => {
    sb.importRatings({ text: () => Promise.resolve(payloadRev) });
    Promise.resolve().then(() => Promise.resolve().then(resolve));
  });
  const afterRev = JSON.parse(storage.get('verifier.rating.v1.pyra300-003'));
  assert.equal(afterRev.revealed, true);
  assert.doesNotMatch(getEl('ratingImportStatus').textContent, /mismatch/i);
});

test('saveRating and revealRating ignore edits while loading and renderRatingPanel shows live drift when fields differ', () => {
  const { sb, storage, getEl, setState, patchState } = makeRatingSandbox();
  setState({ samples: [SAMPLE], idx: 0, revealed: false, loading: true, targetCut: null, liveCut: null, detectorHash: 'h1' });
  vm.runInContext('saveRating({ label: "Clear cut" }); revealRating();', sb);
  assert.equal(storage.size, 0, 'loading guard must block writes');
  assert.equal(vm.runInContext('ratingState.revealed', sb), false, 'loading guard must block reveal');

  // Revealed live cut with same arc but different conf/roadFrac must surface drift note.
  patchState({ loading: false, revealed: true, liveCut: { ...SAMPLE.cut, conf: 'uncertain', roadFrac: 62, saved: 200 } });
  vm.runInContext('saveRating({ label: "Clear cut" }); renderRatingPanel();', sb);
  assert.match(getEl('ratingReveal').textContent, /live: uncertain, road 62%, saved 200 m/i);
});

test('importRatings refuses unpinned sample_id-only records when detector_hash is missing or mismatched', async () => {
  const { sb, storage, getEl, setState } = makeRatingSandbox();
  setState({ samples: [SAMPLE], idx: 0, revealed: false, loading: false, targetCut: SAMPLE.cut, liveCut: SAMPLE.cut, detectorHash: 'livehash1' });
  sb.showRatingSample = () => {};

  // Pre-pinning export: no detector_hash, no event/bib/km/arc — must be skipped, not silently matched by sample_id.
  const unpinnedNoHash = JSON.stringify({
    exported_at: '2026-12-15T19:33:41.966Z',
    ratings: [{ sample_id: SAMPLE.sample_id, label: 'Clear cut', confidence: 'high', tags: [], note: '' }],
  });
  await new Promise(resolve => {
    sb.importRatings({ text: () => Promise.resolve(unpinnedNoHash) });
    Promise.resolve().then(() => Promise.resolve().then(resolve));
  });
  assert.equal(storage.size, 0, 'unpinned export without detector_hash must not write to storage');
  assert.match(getEl('ratingImportStatus').textContent, /1 skipped/i);
  assert.match(getEl('ratingImportStatus').textContent, /detector_hash/i);

  // Unpinned export with mismatched detector_hash must also be skipped.
  const unpinnedBadHash = JSON.stringify({
    detector_hash: 'oldhash9',
    ratings: [{ sample_id: SAMPLE.sample_id, label: 'Clear cut', confidence: 'high', tags: [], note: '' }],
  });
  await new Promise(resolve => {
    sb.importRatings({ text: () => Promise.resolve(unpinnedBadHash) });
    Promise.resolve().then(() => Promise.resolve().then(resolve));
  });
  assert.equal(storage.size, 0, 'unpinned export with mismatched detector_hash must not write to storage');
  assert.match(getEl('ratingImportStatus').textContent, /1 skipped/i);
  assert.match(getEl('ratingImportStatus').textContent, /detector_hash mismatch/i);
});

test('ratingOf ignores legacy unpinned localStorage entries so stale browser storage never collides', () => {
  const { sb, storage, setState } = makeRatingSandbox();
  setState({ samples: [SAMPLE], idx: 0, revealed: false, loading: false, targetCut: SAMPLE.cut, liveCut: SAMPLE.cut, detectorHash: 'livehash1' });
  // Simulate a leftover pre-pinning Dec 15 record in browser localStorage (no event/bib/km/arc).
  storage.set('verifier.rating.v1.' + SAMPLE.sample_id, JSON.stringify({
    label: 'Clear cut', confidence: 'high', tags: [], note: 'stale',
  }));
  const res = vm.runInContext('ratingOf(ratingState.samples[0])', sb);
  assert.equal(res, null, 'legacy unpinned localStorage entry must be ignored');
});

test('check_rating_regression.mjs refuses unpinned export without matching detector_hash', () => {
  const tmpPath = join(tmpdir(), `ct-unpinned-test-${Date.now()}.json`);
  writeFileSync(tmpPath, JSON.stringify({
    exported_at: '2026-12-15T19:33:41.966Z',
    ratings: [{ sample_id: 'pyra300-003', label: 'Clear cut', confidence: 'high' }],
  }));
  try {
    assert.throws(
      () => execFileSync(process.execPath, [join(root, 'scripts', 'check_rating_regression.mjs'), tmpPath], { encoding: 'utf8', stdio: 'pipe' }),
      err => {
        const msg = (err.stderr || '') + (err.stdout || '');
        assert.match(msg, /unpinned|detector_hash/i);
        return true;
      }
    );
  } finally {
    try { unlinkSync(tmpPath); } catch {}
  }
});

test('drawCuts and drawRatingFallback render pathCoords with intermediate fixes and fall back to chordCoords', () => {
  const { sb, polylines, setState } = makeRatingSandbox();
  const pathCoords = [[52.6, 16.1], [52.6006, 16.1003], [52.601, 16.101]];
  const sampleWithPath = { ...SAMPLE, cut: { ...SAMPLE.cut, pathCoords } };
  setState({ samples: [sampleWithPath], idx: 0, revealed: false, loading: false, targetCut: sampleWithPath.cut, liveCut: sampleWithPath.cut, detectorHash: 'h1' });

  vm.runInContext('drawCuts([ratingState.samples[0].cut]);', sb);
  assert.equal(polylines.length, 2);
  assert.deepEqual(polylines[1].coords, pathCoords, 'drawCuts must render pathCoords through intermediate fixes');

  polylines.length = 0;
  vm.runInContext('drawRatingFallback(ratingState.samples[0]);', sb);
  assert.equal(polylines.length, 2);
  assert.deepEqual(polylines[1].coords, pathCoords, 'drawRatingFallback must render pathCoords when present');

  // Legacy sample without pathCoords falls back cleanly to chordCoords.
  polylines.length = 0;
  setState({ samples: [SAMPLE], idx: 0, revealed: false, loading: false, targetCut: SAMPLE.cut, liveCut: null, detectorHash: 'h1' });
  vm.runInContext('drawRatingFallback(ratingState.samples[0]);', sb);
  assert.equal(polylines.length, 2);
  assert.deepEqual(polylines[1].coords, SAMPLE.cut.chordCoords, 'legacy sample without pathCoords must fall back to chordCoords');
});

test('negative saved and beyondCorridor format cleanly when unblinded without leaking in blind mode', () => {
  const { sb, polylines, getEl, setState, patchState } = makeRatingSandbox();
  const bypassCut = {
    km: 42000, arc: 1500, saved: -955, depth: 2400,
    roadFrac: 5, maxDt: 30, conf: 'probable', kind: 'bypass', beyondCorridor: true,
    path: 2455, dur: 420, chord: 1100,
    latlngs: [[52.5, 16.2], [52.52, 16.22]],
    chordCoords: [[52.5, 16.2], [52.52, 16.22]],
    pathCoords: [[52.5, 16.2], [52.51, 16.25], [52.52, 16.22]],
  };
  const bypassSample = {
    sample_id: 'korba2026-099',
    event: 'poznanska_korba_2026',
    rider_bib: '145',
    rider_name: 'Detour Rider',
    is_rerate: false,
    cut: bypassCut,
  };

  // Blind mode: formats +955 m longer neutrally, never says "saved -955 m",
  // and never leaks conf, kind ("Detour / bypass"), or beyondCorridor ("outside 2 km road map").
  setState({ samples: [bypassSample], idx: 0, revealed: false, loading: false, targetCut: bypassCut, liveCut: bypassCut, detectorHash: 'h1' });
  vm.runInContext('drawCuts([ratingState.samples[0].cut]); renderRatingPanel();', sb);
  assert.match(polylines[0].popup, /\+955 m longer/);
  assert.doesNotMatch(polylines[0].popup, /saved -955/i);
  assert.doesNotMatch(polylines[0].popup, /probable|bypass|detour|outside 2 km/i);
  assert.match(getEl('ratingFacts').textContent, /\+955 m longer/);
  assert.doesNotMatch(getEl('ratingFacts').textContent, /saved -955|probable|bypass|detour|outside 2 km/i);

  // Unblinded (revealed) in rating mode: target keeps "Target section" heading,
  // shows +955 m longer and "outside 2 km road map" instead of "on road: 5%".
  polylines.length = 0;
  patchState({ revealed: true });
  vm.runInContext('saveRating({ label: "Clear cut" }); drawCuts([ratingState.samples[0].cut]); renderRatingPanel();', sb);
  assert.match(polylines[0].popup, /<b>Target section<\/b>/);
  assert.match(polylines[0].popup, /\+955 m longer/);
  assert.match(polylines[0].popup, /outside 2 km road map/);
  assert.doesNotMatch(polylines[0].popup, /saved -955|on road: 5%/i);
  assert.match(getEl('ratingReveal').textContent, /\+955 m longer/);
  assert.match(getEl('ratingReveal').textContent, /outside 2 km road map/);
  assert.doesNotMatch(getEl('ratingReveal').textContent, /saved -955|road 5%/i);

  // Normal non-rating mode: longer bypass popup & sidebar list show "Detour / bypass",
  // "+955 m longer", and "outside 2 km road map".
  polylines.length = 0;
  setState(null);
  sb.__cut = bypassCut;
  vm.runInContext(
    'drawCuts([__cut]); showStats({ name: "Detour Rider", bib: "145" }, [], { ridden: 10000, offDist: 2500, offTime: 420, driftDist: 0, maxDev: 2400, maxDevAt: 0, excursions: [], courseLen: 10000 }, { coveredArc: 8500 }, [__cut], "platform", 20);',
    sb
  );
  assert.match(polylines[0].popup, /<b>Detour \/ bypass<\/b>/);
  assert.match(polylines[0].popup, /\+955 m longer/);
  assert.match(polylines[0].popup, /outside 2 km road map/);
  assert.doesNotMatch(polylines[0].popup, /saved -955|on road: 5%/i);
  const evHtml = JSON.stringify(getEl('evidence').children);
  assert.match(evHtml, /Detour \/ bypass \(probable\)/);
  assert.match(evHtml, /\+955 m longer/);
  assert.match(evHtml, /outside 2 km road map/);
  assert.doesNotMatch(evHtml, /saved -955|road 5%/i);
});

test('fast / motorized speed cue appears only in non-blind views for >54 km/h non-artifact cuts', () => {
  const { sb, polylines, getEl, setState, patchState } = makeRatingSandbox();
  const fastCut = {
    km: 159698, arc: 2449, saved: 777, depth: 324,
    roadFrac: 100, maxDt: 30, conf: 'probable', kind: 'shortcut', beyondCorridor: false,
    path: 1842, dur: 120, chord: 1819, // 55.26 km/h -> avg 55 km/h
    latlngs: [[52.2, 16.9], [52.22, 16.92]],
    chordCoords: [[52.2, 16.9], [52.22, 16.92]],
    pathCoords: [[52.2, 16.9], [52.21, 16.91], [52.22, 16.92]],
  };
  const slowCut = { ...fastCut, km: 50000, path: 1200, dur: 120 }; // 36 km/h
  const artifactFastCut = { ...fastCut, km: 60000, conf: 'artifact' };
  const sample = {
    sample_id: 'audit-korba2026-145', event: 'poznanska_korba_2026',
    rider_bib: '145', rider_name: 'Fast Rider', is_rerate: false, cut: fastCut,
  };

  // Blind rating mode: speed cue must NOT leak in popup or #ratingFacts.
  setState({ samples: [sample], idx: 0, revealed: false, loading: false, targetCut: fastCut, liveCut: fastCut, detectorHash: 'h1' });
  vm.runInContext('drawCuts([ratingState.samples[0].cut]); renderRatingPanel();', sb);
  assert.doesNotMatch(polylines[0].popup, /fast \/ motorized|km\/h/i);
  assert.doesNotMatch(getEl('ratingFacts').textContent, /fast \/ motorized|km\/h/i);

  // Revealed rating popup: shows cue.
  polylines.length = 0;
  patchState({ revealed: true });
  vm.runInContext('saveRating({ label: "Clear cut" }); drawCuts([ratingState.samples[0].cut]);', sb);
  assert.match(polylines[0].popup, /avg 55 km\/h — fast \/ motorized/);

  // Normal non-rating mode: fast probable shows cue; slow (<=54 km/h) and artifact omit it.
  polylines.length = 0;
  setState(null);
  sb.__cuts = [fastCut, slowCut, artifactFastCut];
  vm.runInContext(
    'drawCuts(__cuts); showStats({ name: "Fast Rider", bib: "145" }, [], { ridden: 10000, offDist: 2000, offTime: 120, driftDist: 0, maxDev: 1400, maxDevAt: 0, excursions: [], courseLen: 10000 }, { coveredArc: 7500 }, __cuts, "platform", 20);',
    sb
  );
  // polylines holds [arc, path] per cut => indices 0, 2, 4
  assert.match(polylines[0].popup, /avg 55 km\/h — fast \/ motorized/);
  assert.doesNotMatch(polylines[2].popup, /fast \/ motorized/i);
  assert.doesNotMatch(polylines[4].popup, /fast \/ motorized/i);
  const evHtml = JSON.stringify(getEl('evidence').children);
  assert.match(evHtml, /avg 55 km\/h — fast \/ motorized/);
});

test('check_rating_regression.mjs hard-fails on missed Clear cut and flagged verge-drift sample', () => {
  const mkTmp = (tag, ratings) => {
    const p = join(tmpdir(), `ct-reg-${tag}-${Date.now()}-${Math.random().toString(36).slice(2)}.json`);
    writeFileSync(p, JSON.stringify({ schema_version: 2, detector_hash: 'test', ratings }));
    return p;
  };
  // 1) Missed Clear cut: zimowy_szwung_2026_50 #56 @ km 48327 is unflagged -> must exit non-zero.
  const missedCutPath = mkTmp('clearcut', [{
    sample_id: 'test-missed-clearcut', event: 'zimowy_szwung_2026_50', rider_bib: '56',
    km: 48327, arc: 3491, population: 'corner', label: 'Clear cut', confidence: 'high',
    cut: { km: 48327, arc: 3491, saved: -29, depth: 80, roadFrac: 0, maxDt: 6, conf: 'not flagged', chord: 3523 },
  }]);
  // 2) Flagged verge-drift: zimowy_szwung_2026_50 #58 @ km 52354 is confirmed -> must exit non-zero.
  const flaggedDriftPath = mkTmp('vergedrift', [{
    sample_id: 'test-flagged-drift', event: 'zimowy_szwung_2026_50', rider_bib: '58',
    km: 52354, arc: 321, population: 'verge-drift', label: 'Rode course', confidence: 'high',
    cut: { km: 52354, arc: 321, saved: 217, depth: 160, roadFrac: 100, maxDt: 5, conf: 'not flagged', chord: 114 },
  }]);
  try {
    assert.throws(
      () => execFileSync(process.execPath, [join(root, 'scripts', 'check_rating_regression.mjs'), missedCutPath], { encoding: 'utf8', stdio: 'pipe' }),
      err => {
        const msg = (err.stderr || '') + (err.stdout || '');
        assert.match(msg, /CLEAR CUT REGRESSION/);
        assert.match(msg, /clear-cut miss/i);
        return true;
      }
    );
    assert.throws(
      () => execFileSync(process.execPath, [join(root, 'scripts', 'check_rating_regression.mjs'), flaggedDriftPath], { encoding: 'utf8', stdio: 'pipe' }),
      err => {
        const msg = (err.stderr || '') + (err.stdout || '');
        assert.match(msg, /VERGE-DRIFT REGRESSION/);
        assert.match(msg, /verge-drift regression/i);
        return true;
      }
    );
  } finally {
    for (const p of [missedCutPath, flaggedDriftPath]) { try { unlinkSync(p); } catch {} }
  }
});
