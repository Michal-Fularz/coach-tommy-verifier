// Unit and verifier.html contract tests for Event Triage & Course-Audit View
// (src/triage.js + verifier.html).
// Run: node --test checks/triage.test.mjs
import { readFileSync } from 'fs';
import { createRequire } from 'module';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const M = require(join(root, 'src', 'matching.js'));
const T = require(join(root, 'src', 'triage.js'));

const html = readFileSync(join(root, 'verifier.html'), 'utf8');
const m = html.match(/<script>\n("use strict";[\s\S]*)<\/script>/);
if (!m) { console.error('cannot locate main inline script in verifier.html'); process.exit(1); }
const APP_CODE = m[1];
const MATCHING = readFileSync(join(root, 'src', 'matching.js'), 'utf8');
const TRIAGE = readFileSync(join(root, 'src', 'triage.js'), 'utf8');
const MANIFEST = readFileSync(join(root, 'data', 'app', 'events.js'), 'utf8');
const CONFIG = readFileSync(join(root, 'data', 'app', 'event_config.js'), 'utf8');

// ---- Domain helpers --------------------------------------------------------
function mkCut(overrides = {}) {
  return {
    km: 11200, arc: 600, saved: -2800, path: 3400, dur: 450, chord: 500,
    depth: 900, conf: 'probable', kind: 'bypass', beyondCorridor: false,
    roadFrac: 100, maxDt: 30, t0: 1000,
    latlngs: [[52.4, 16.9], [52.41, 16.91]],
    chordCoords: [[52.4, 16.9], [52.41, 16.91]],
    pathCoords: [[52.4, 16.9], [52.405, 16.92], [52.41, 16.91]],
    ...overrides,
  };
}

function mkEntry(bib, cuts, name = `Rider ${bib}`) {
  return { rider: { bib: String(bib), name }, cuts };
}

function parseBundle(relPath) {
  const txt = readFileSync(join(root, relPath), 'utf8');
  return JSON.parse(txt.slice(txt.indexOf('=') + 1).replace(/;\s*$/, ''));
}

function makeEl(tag = 'div', hidden = false) {
  const classes = new Set();
  const el = {
    tag, textContent: '', innerHTML: '', value: '', hidden,
    disabled: false, checked: false, className: '', style: {}, dataset: {},
    children: [],
    classList: {
      add(c) { classes.add(c); },
      remove(c) { classes.delete(c); },
      toggle(c, force) {
        const on = force == null ? !classes.has(c) : !!force;
        if (on) classes.add(c); else classes.delete(c);
        return on;
      },
      contains(c) { return classes.has(c); },
    },
    setAttribute() {},
    select() {},
    focus() {},
    appendChild(c) { this.children.push(c); return c; },
    append(...cs) { this.children.push(...cs); },
    replaceChildren(...cs) { this.children = cs; },
    remove() {}, click() {}, addEventListener() {},
    querySelector() { return makeEl('span'); },
  };
  return el;
}

function walkTree(node, out = []) {
  if (!node || typeof node === 'string') return out;
  out.push(node);
  for (const c of (node.children || [])) walkTree(c, out);
  return out;
}

function makeSandbox({
  href = 'https://michal-fularz.github.io/coach-tommy-verifier/verifier.html',
  storageMap = new Map(),
  blockStorage = false,
  delays = {},
} = {}) {
  const parsedUrl = new URL(href);
  const byId = new Map();
  byId.set('eventStage', makeEl('div', false));
  byId.set('modeTabs', makeEl('div', true));
  byId.set('triagePane', makeEl('div', true));
  byId.set('copyLink', makeEl('button', true));
  byId.set('riderToggle', makeEl('button', true));
  byId.set('autoT', Object.assign(makeEl('input', false), { checked: true }));
  byId.set('tol', Object.assign(makeEl('input', false), { value: '20' }));
  byId.set('showPoints', Object.assign(makeEl('input', false), { checked: true }));

  const getEl = id => { if (!byId.has(id)) byId.set(id, makeEl()); return byId.get(id); };
  const flyToBoundsCalls = [];
  const layerGroups = [];

  const localStorage = blockStorage
    ? {
        getItem() { throw new Error('blocked'); },
        setItem() { throw new Error('blocked'); },
        removeItem() { throw new Error('blocked'); },
      }
    : {
        getItem: k => storageMap.has(k) ? storageMap.get(k) : null,
        setItem: (k, v) => { storageMap.set(k, String(v)); },
        removeItem: k => { storageMap.delete(k); },
      };

  const sandbox = {
    console,
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout,
    URL,
    URLSearchParams,
    location: { href: parsedUrl.href, search: parsedUrl.search, hostname: parsedUrl.hostname },
    window: { innerWidth: 1024, localStorage },
    navigator: {},
    fetch: () => new Promise(() => {}),
    document: {
      head: { appendChild() {} },
      body: makeEl('body'),
      activeElement: null,
      getElementById: getEl,
      querySelector: () => null,
      querySelectorAll(sel) {
        if (sel === '.triage-rider') {
          return walkTree(getEl('triageRiders')).filter(n => typeof n.className === 'string' && n.className.includes('triage-rider'));
        }
        return [];
      },
      addEventListener() {},
      createTextNode: txt => String(txt),
      createElement(tag) {
        if (tag !== 'script') return makeEl(tag);
        const el = { remove() {} };
        Object.defineProperty(el, 'src', {
          set(v) {
            const delayKey = Object.keys(delays).find(s => v.endsWith(s));
            setTimeout(() => {
              let js;
              try { js = readFileSync(join(root, v), 'utf8'); }
              catch (e) { el.onerror && el.onerror(e); return; }
              vm.runInContext(js, sandbox);
              el.onload && el.onload();
            }, delayKey ? delays[delayKey] : 0);
          },
          get() { return null; },
        });
        return el;
      },
    },
    L: {
      map: () => ({
        addLayer() {}, setView() {}, fitBounds() {},
        flyToBounds(bounds, opts) { flyToBoundsCalls.push({ bounds, opts }); },
        flyTo() {}, once() {}, on() {},
        getZoom: () => 15, invalidateSize() {},
      }),
      control: Object.assign(() => ({ addTo() {} }), { zoom: () => ({ addTo() {} }) }),
      tileLayer: () => ({ addTo() {} }),
      layerGroup: () => {
        const layers = new Set();
        const grp = {
          layers,
          clearCount: 0,
          addTo() { return this; },
          clearLayers() { layers.clear(); this.clearCount++; },
          hasLayer(l) { return layers.has(l); },
          _add(l) { layers.add(l); },
        };
        layerGroups.push(grp);
        return grp;
      },
      polyline(coords, opts) {
        const layer = {
          coords, opts, popup: null,
          addTo(group) { if (group && group._add) group._add(this); return this; },
          bindPopup(txt) { this.popup = txt; return this; },
          bindTooltip() { return this; },
          openPopup() { return this; },
          on() { return this; },
          getBounds: () => ({ coords }),
        };
        return layer;
      },
      marker: () => ({ addTo() { return this; }, bindTooltip() { return this; } }),
      circleMarker: () => ({ addTo() { return this; }, bindTooltip() { return this; } }),
      popup: () => ({ setLatLng() { return this; }, setContent() { return this; }, openOn() { return this; } }),
      DomUtil: { create: tag => makeEl(tag) },
    },
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(MATCHING, sandbox);
  vm.runInContext(TRIAGE, sandbox);
  vm.runInContext(MANIFEST, sandbox);
  vm.runInContext(CONFIG, sandbox);
  vm.runInContext(APP_CODE, sandbox);
  // layerGroups order: 0=course, 1=ghost, 2=cuts, 3=triage, 4=rider, 5=points
  return { sb: sandbox, getEl, flyToBoundsCalls, triageGroup: layerGroups[3], storageMap };
}

const sleep = ms => new Promise(r => setTimeout(r, ms));
async function until(fn, ms = 5000) {
  const t0 = Date.now();
  while (!fn()) {
    if (Date.now() - t0 > ms) throw new Error('timeout waiting for condition');
    await sleep(10);
  }
}

// ---- 1. Pure src/triage.js unit tests --------------------------------------
test('isRealRider skips synthetic bib 0 (string or number) and null', () => {
  assert.equal(T.isRealRider({ bib: '0', name: 'Upload GPX here' }), false);
  assert.equal(T.isRealRider({ bib: 0, name: 'Upload GPX here' }), false);
  assert.equal(T.isRealRider(null), false);
  assert.equal(T.isRealRider({ bib: '10', name: 'Alice' }), true);
  assert.equal(T.isRealRider({ bib: 145, name: 'Bob' }), true);
});

test('250 m midpoint clustering unifies cuts straddling a 200 m start-km boundary', () => {
  // Mirrors poznanska_korba_2026 km 11.5 reroute: 3 riders starting at 11.20 km
  // (arc 620 m -> mid 11,510) + 2 riders starting at 11.36 km (arc 500 m -> mid 11,610)
  // plus 1 synthetic bib 0 rider who must be excluded from denominators.
  const entries = [
    mkEntry('0', [mkCut({ km: 11200, arc: 620 })], 'Upload GPX here'),
    mkEntry('1', [mkCut({ km: 11200, arc: 620, saved: -2880 })]),
    mkEntry('2', [mkCut({ km: 11240, arc: 600, saved: -2890 })]),
    mkEntry('3', [mkCut({ km: 11280, arc: 585, saved: -2885 })]),
    mkEntry('4', [mkCut({ km: 11364, arc: 500, saved: -2900 })]),
    mkEntry('5', [mkCut({ km: 11364, arc: 495, saved: -2870 })]),
    mkEntry('6', []),
  ];
  const rep = T.analyzeEventTriage(entries);
  assert.equal(rep.totalRiders, 6, 'synthetic bib 0 must be excluded from totalRiders');
  assert.equal(rep.clusters.length, 1);
  const cl = rep.clusters[0];
  assert.equal(cl.id, 'b:46');
  assert.equal(cl.centerKm, 11500);
  assert.equal(cl.riders, 5);
  assert.equal(cl.totalRiders, 6);
  assert.equal(cl.pct, 83);
  assert.equal(cl.isDetour, true);
  assert.equal(cl.medSaved, -2885);
});

test('bimodal & asymmetric outlier-arc guards prevent macro-skip absorption (Korba 2026 b:131 shape)', () => {
  // Case A: [116, 136, 2486, 2486] sharing midpoint ~32,840 (bucket 131).
  // Lower median is 136 -> upper ceiling is 636 -> both 2,486 m shortcuts are excluded.
  // Only 2 local inliers remain (< minRiders=3 on 6-rider event), so bucket must NOT form a cluster.
  const bimodal = [
    mkEntry('1', [mkCut({ km: 32780, arc: 116, saved: -50 })]),
    mkEntry('2', [mkCut({ km: 32770, arc: 136, saved: -60 })]),
    mkEntry('31', [mkCut({ km: 31600, arc: 2486, saved: 600, kind: 'shortcut' })]),
    mkEntry('32', [mkCut({ km: 31600, arc: 2486, saved: 610, kind: 'shortcut' })]),
    mkEntry('40', []),
    mkEntry('41', []),
  ];
  assert.equal(T.buildCourseClusters(bimodal).length, 0);

  // Add a 3rd local ~120 m detour -> cluster forms with 3 riders ONLY; muting it must NOT mute #31/#32's 2,486 m shortcuts!
  const bimodal3 = [...bimodal, mkEntry('3', [mkCut({ km: 32775, arc: 120, saved: -55 })])];
  const clBefore = T.buildCourseClusters(bimodal3);
  assert.equal(clBefore.length, 1);
  assert.equal(clBefore[0].riders, 3, 'macro-shortcuts must not inflate cluster rider count');
  const afterMute = T.analyzeEventTriage(bimodal3, { mutedIds: [clBefore[0].id] });
  assert.deepEqual(afterMute.riders.map(r => r.rider.bib), ['32', '31'],
    'muting local 120 m detour must leave #31 and #32 2,486 m shortcuts unmuted (sorted by saved desc)');

  // Case B: symmetric lower bound on [200, 6000, 6000] with minRiders=3:
  // anchor = 6000, 200 m wiggle fails 6000 <= max(200*3, 200+500) = 700 -> only 2 inliers remain -> dropped.
  const asym = [
    mkEntry('1', [mkCut({ km: 29900, arc: 200, saved: 50 })]),
    mkEntry('2', [mkCut({ km: 27000, arc: 6000, saved: 1200 })]),
    mkEntry('3', [mkCut({ km: 27000, arc: 6000, saved: 1100 })]),
    mkEntry('4', []),
    mkEntry('5', []),
  ];
  assert.equal(T.buildCourseClusters(asym).length, 0,
    'unrelated 200 m wiggle must not supply 3rd rider for a 2-rider 6 km skip');
});

test('cross-tier mute anchor stability and non-orphaning of muted uncertain-only clusters', () => {
  // Bucket b:40 (mid ~10,000): 3 primary 800 m cuts + 10 short 80 m uncertain chords.
  // Primary-anchored bucketAnchor=800 m ensures muting b:40 reliably mutes all 3 primary cuts
  // instead of being hijacked by the 80 m uncertain chords.
  const entries = [
    mkEntry('1', [mkCut({ km: 9600, arc: 800, saved: -400, conf: 'probable' })]),
    mkEntry('2', [mkCut({ km: 9610, arc: 810, saved: -410, conf: 'probable' })]),
    mkEntry('3', [mkCut({ km: 9590, arc: 790, saved: -390, conf: 'probable' })]),
  ];
  for (let i = 10; i < 20; i++) {
    entries.push(mkEntry(String(i), [
      mkCut({ km: 9960, arc: 80, saved: 20, conf: 'uncertain', kind: 'shortcut' }),
      // Also an uncertain-only bend at b:80 (mid ~20,000)
      mkCut({ km: 19950, arc: 100, saved: 40, conf: 'uncertain', kind: 'shortcut' }),
    ]));
  }

  const mutedPrimary = T.analyzeEventTriage(entries, { mutedIds: ['b:40'], includeUncertain: false });
  assert.equal(mutedPrimary.riders.length, 0, 'all 3 primary cuts in b:40 must be muted');
  assert.equal(mutedPrimary.summary.tiers.probable.riders, 0);

  // Now mute the uncertain-only bend b:80 while includeUncertain=false:
  // b:80 must STILL appear in clusters (muted: true) so the organizer can individually unmute it!
  const mutedUnc = T.analyzeEventTriage(entries, { mutedIds: ['b:80'], includeUncertain: false });
  const uncCluster = mutedUnc.clusters.find(c => c.id === 'b:80');
  assert.ok(uncCluster, 'muted uncertain-only cluster must remain visible when includeUncertain=false');
  assert.equal(uncCluster.muted, true);
  assert.equal(uncCluster.riders, 10);
  assert.equal(uncCluster.tierCounts.uncertain, 10);
  assert.equal(mutedUnc.summary.mutedCutsCount, 10);
});

test('muting filters summary/riders without mutating inputs, showMuted reveals them, and medSaved===0 is not detour', () => {
  const cutA = mkCut({ km: 11200, arc: 600, saved: 0, conf: 'probable' });
  const cutB = mkCut({ km: 11210, arc: 600, saved: 0, conf: 'probable' });
  const cutC = mkCut({ km: 11220, arc: 600, saved: 0, conf: 'probable' });
  const extra = mkCut({ km: 50000, arc: 900, saved: 300, conf: 'confirmed', kind: 'shortcut' });
  const entries = [
    mkEntry('1', [cutA, extra]),
    mkEntry('2', [cutB]),
    mkEntry('3', [cutC]),
    mkEntry('4', []),
    mkEntry('5', []),
  ];

  const base = T.analyzeEventTriage(entries);
  assert.equal(base.clusters[0].isDetour, false, 'medSaved === 0 must not be labeled Detour');
  assert.equal(base.summary.tiers.probable.riders, 3);
  assert.equal(base.summary.tiers.probable.ratePer100, 60);
  assert.equal(base.riders.length, 3);

  const muted = T.analyzeEventTriage(entries, { mutedIds: [base.clusters[0].id] });
  assert.equal(muted.summary.tiers.probable.riders, 0);
  assert.equal(muted.summary.tiers.confirmed.riders, 1);
  assert.equal(muted.summary.tiers.confirmed.ratePer100, 20);
  assert.equal(muted.riders.length, 1);
  assert.equal(muted.riders[0].rider.bib, '1');
  assert.equal(entries[1].cuts.length, 1, 'input cut arrays must never be mutated');

  const shown = T.analyzeEventTriage(entries, { mutedIds: [base.clusters[0].id], showMuted: true });
  assert.equal(shown.riders.length, 3);
  assert.equal(shown.riders.find(r => r.rider.bib === '2').allMuted, true);
  assert.equal(shown.riders.find(r => r.rider.bib === '1').allMuted, false);
});

test('rider ranking, rounded fast/motorized parity, and fast secondary cut surfacing', () => {
  // 54.2 km/h -> rounds to 54 (NOT > 54); 54.6 km/h -> rounds to 55 (> 54 -> fast)
  assert.equal(T.cutSpeedKmh(mkCut({ path: 1506, dur: 100 })), 54);
  assert.equal(T.isFastCut(mkCut({ path: 1506, dur: 100 })), false);
  assert.equal(T.cutSpeedKmh(mkCut({ path: 1517, dur: 100 })), 55);
  assert.equal(T.isFastCut(mkCut({ path: 1517, dur: 100 })), true);
  assert.equal(T.isFastCut(mkCut({ path: 2000, dur: 100, conf: 'artifact' })), false);

  const entries = [
    // Rider #10: small confirmed cut + fast 1200 m probable cut -> confirmed tier + maxArc 1200 ranks first AND hasFast=true
    mkEntry('10', [
      mkCut({ km: 5000, arc: 150, saved: 50, path: 100, dur: 20, conf: 'confirmed' }),
      mkCut({ km: 25000, arc: 1200, saved: 400, path: 2000, dur: 100, conf: 'probable' }), // 72 km/h
    ]),
    // Rider #2: 400 m confirmed cut -> ranks after #10 (confirmed, maxArc 400 < 1200) and ahead of #5 (probable)
    mkEntry('2', [mkCut({ km: 8000, arc: 400, saved: 120, path: 280, dur: 40, conf: 'confirmed' })]),
    // Rider #5: probable cut
    mkEntry('5', [mkCut({ km: 12000, arc: 900, saved: 300, path: 600, dur: 90, conf: 'probable' })]),
    // Rider #9: uncertain cut (excluded by default)
    mkEntry('9', [mkCut({ km: 15000, arc: 1500, saved: 500, path: 1000, dur: 120, conf: 'uncertain' })]),
  ];

  const primary = T.analyzeEventTriage(entries);
  assert.deepEqual(primary.riders.map(r => r.rider.bib), ['10', '2', '5']);
  const r10 = primary.riders.find(r => r.rider.bib === '10');
  assert.equal(r10.topCut.conf, 'confirmed');
  assert.equal(r10.hasFast, true, 'hasFast must detect fast secondary cut even when topCut is slower');
  assert.equal(r10.fastMaxKmh, 72);

  const withUnc = T.analyzeEventTriage(entries, { includeUncertain: true });
  assert.deepEqual(withUnc.riders.map(r => r.rider.bib), ['10', '2', '5', '9']);
});

test('runChunkedScan respects chunkSize, maxChunkMs, pre-item cancellation, and empty input', async () => {
  // Empty input
  const emptyProgress = [];
  const emptyRes = await T.runChunkedScan([], () => {}, { onProgress: (d, t) => emptyProgress.push([d, t]) });
  assert.deepEqual(emptyRes, { cancelled: false, completed: 0, total: 0 });
  assert.deepEqual(emptyProgress, [[0, 0]]);

  // Dual-cap: chunkSize=10, maxChunkMs=20, fake clock advances 15 ms per item -> 2 items per slice
  let clock = 0;
  const processed = [];
  const progress = [];
  const res = await T.runChunkedScan(
    [1, 2, 3, 4, 5],
    x => { processed.push(x); clock += 15; },
    { chunkSize: 10, maxChunkMs: 20, now: () => clock, onProgress: (d, t) => progress.push([d, t]) }
  );
  assert.deepEqual(res, { cancelled: false, completed: 5, total: 5 });
  assert.deepEqual(processed, [1, 2, 3, 4, 5]);
  assert.deepEqual(progress, [[2, 5], [4, 5], [5, 5]]);

  // Pre-item cancellation stops immediately without extra work
  const seen = [];
  let cancel = false;
  const cancelRes = await T.runChunkedScan(
    [10, 20, 30, 40],
    x => { seen.push(x); if (x === 20) cancel = true; },
    { chunkSize: 4, isCancelled: () => cancel }
  );
  assert.deepEqual(cancelRes, { cancelled: true, completed: 2, total: 4 });
  assert.deepEqual(seen, [10, 20]);
});

// ---- 2. Real-data smoke test on zimowy_szwung_2026_50 ----------------------
test('real-data smoke: zimowy_szwung_2026_50 detects km 14.5 cluster (7/12 = 58%) and mute filtering', () => {
  const data = parseBundle('data/app/zimowy_szwung_2026_50.js');
  const roads = parseBundle('data/app/zimowy_szwung_2026_50.roads.js');
  const segGrid = M.buildSegGrid(data.course.points);
  const roadGrid = M.buildRoadGrid(roads, data.course.points, segGrid);
  const cum = M.courseCumulative(data.course.points);

  const entries = data.riders.filter(T.isRealRider).map(rider => {
    const proj = M.projectTrack(rider.points, data.course.points, cum, segGrid);
    const cov = M.detectCuts(rider.points, proj, data.course.points, cum, roadGrid);
    return { rider, cuts: cov.cuts };
  });

  const rep = T.analyzeEventTriage(entries);
  assert.equal(rep.totalRiders, 12);
  assert.equal(rep.clusters.length, 1);
  assert.equal(rep.clusters[0].id, 'b:58');
  assert.equal(rep.clusters[0].centerKm, 14500);
  assert.equal(rep.clusters[0].riders, 7);
  assert.equal(rep.clusters[0].pct, 58);

  const muted = T.analyzeEventTriage(entries, { mutedIds: ['b:58'] });
  assert.equal(muted.summary.mutedCutsCount, 7);
  assert.ok(muted.riders.length < rep.riders.length, 'muting km 14.5 cluster must reduce flagged riders');
});

// ---- 3. verifier.html VM contract tests ------------------------------------
test('?rating=1 keeps #modeTabs and #triagePane hidden and blocks startTriageScan', async () => {
  const { sb, getEl } = makeSandbox({
    href: 'https://michal-fularz.github.io/coach-tommy-verifier/verifier.html?rating=1',
  });
  assert.equal(getEl('modeTabs').hidden, true);
  assert.equal(getEl('triagePane').hidden, true);
  await sb.selectEvent('zimowy_szwung_2026_50');
  vm.runInContext('setSidebarTab("triage");', sb);
  assert.equal(getEl('triagePane').hidden, true, 'setSidebarTab must no-op in rating mode');
  await vm.runInContext('startTriageScan()', sb);
  assert.equal(vm.runInContext('triageState', sb), null, 'startTriageScan must no-op in rating mode');
});

test('mid-scan event switch aborts old scan, clears triageLayer, and resets triage DOM cleanly', async () => {
  const { sb, getEl, triageGroup } = makeSandbox();
  await until(() => vm.runInContext('event', sb));
  await sb.selectEvent('zimowy_szwung_2026_50');
  vm.runInContext('setSidebarTab("triage");', sb);

  // Start scan on ZS 2026 50, then immediately switch to grasuj_4_2026 (0 real riders)
  const scanPromise = vm.runInContext('startTriageScan()', sb);
  const switchPromise = sb.selectEvent('grasuj_4_2026');
  await Promise.all([scanPromise, switchPromise]);

  assert.equal(vm.runInContext('event.name', sb), 'grasuj_4_2026');
  const st = vm.runInContext('triageState', sb);
  assert.equal(st.eventName, 'grasuj_4_2026');
  assert.equal(st.status, 'idle');
  assert.equal(st.total, 0);
  assert.equal(getEl('triageSummary').hidden, true);
  assert.equal(getEl('triageAudit').hidden, true);
  assert.equal(getEl('triageRiders').hidden, true);
  assert.equal(triageGroup.layers.size, 0);
});

test('cluster click highlights triageLayer without changing activeCutKm; rider click selects & updates deep link; XSS stays inert; mute persists & degrades', async () => {
  const storageMap = new Map();
  const { sb, getEl, flyToBoundsCalls, triageGroup } = makeSandbox({ storageMap });
  await until(() => vm.runInContext('event', sb));
  await sb.selectEvent('zimowy_szwung_2026_50');

  // Inject an XSS payload into one rider's name to prove inert rendering
  vm.runInContext('event.riders.find(r => String(r.bib) !== "0").name = "<img src=x onerror=alert(1)>";', sb);
  vm.runInContext('setSidebarTab("triage");', sb);
  await vm.runInContext('startTriageScan()', sb);

  assert.equal(vm.runInContext('triageState.status', sb), 'done');
  assert.equal(getEl('triageAudit').hidden, false);
  assert.equal(getEl('triageRiders').hidden, false);

  // Inspect audit cluster: click cluster main button -> highlights triageLayer, does NOT mutate activeCutKm
  const auditNodes = walkTree(getEl('triageAudit'));
  const clusterMainBtn = auditNodes.find(n => n.className === 'triage-cluster-main');
  const muteBtn = auditNodes.find(n => n.className === 'triage-mute-btn');
  assert.ok(clusterMainBtn && muteBtn, 'cluster must expose sibling main & mute buttons');
  assert.ok(!walkTree(clusterMainBtn).includes(muteBtn), 'mute button must never be nested inside main button');

  clusterMainBtn.onclick();
  assert.equal(triageGroup.layers.size, 1, 'clicking cluster must highlight on triageLayer');
  assert.equal(vm.runInContext('activeCutKm', sb), null, 'clicking cluster must never mutate activeCutKm');
  assert.equal(flyToBoundsCalls.length, 1);

  // Clicking a rider row clears triageLayer, selects rider, flies to top cut, and updates deep link URL
  const riderNodes = walkTree(getEl('triageRiders'));
  const firstRiderBtn = riderNodes.find(n => typeof n.className === 'string' && n.className.includes('triage-rider'));
  assert.ok(firstRiderBtn);
  // Verify XSS payload was rendered via textContent (never raw innerHTML)
  assert.equal(getEl('triageRiders').innerHTML, '');
  firstRiderBtn.onclick();
  assert.equal(triageGroup.layers.size, 0, 'selectRider must clear triageLayer');
  const bib = vm.runInContext('currentRider.bib', sb);
  const cutKm = vm.runInContext('activeCutKm', sb);
  assert.ok(bib != null && Number.isFinite(cutKm));
  const shareUrl = vm.runInContext('buildShareUrl(event.name, currentRider.bib, activeCutKm)', sb);
  assert.equal(shareUrl, `https://michal-fularz.github.io/coach-tommy-verifier/verifier.html?event=zimowy_szwung_2026_50&rider=${bib}&cut=${cutKm}`);

  // Switching back to Rider tab also clears triageLayer
  clusterMainBtn.onclick();
  assert.equal(triageGroup.layers.size, 1);
  vm.runInContext('setSidebarTab("rider");', sb);
  assert.equal(triageGroup.layers.size, 0, 'switching to Rider tab must clear triageLayer');

  // Toggle Mute reroute -> persists to localStorage under verifier.triage.muted.v1.<event>
  vm.runInContext('setSidebarTab("triage");', sb);
  const countBefore = walkTree(getEl('triageRiders')).filter(n => typeof n.className === 'string' && n.className.includes('triage-rider')).length;
  muteBtn.onclick();
  assert.deepEqual(JSON.parse(storageMap.get('verifier.triage.muted.v1.zimowy_szwung_2026_50')), ['b:58']);
  const countAfter = walkTree(getEl('triageRiders')).filter(n => typeof n.className === 'string' && n.className.includes('triage-rider')).length;
  assert.ok(countAfter < countBefore, 'muting cluster must immediately filter Rider Triage list');

  // Blocked localStorage degrades cleanly to in-session fallback
  const { sb: blockedSb } = makeSandbox({ blockStorage: true });
  await until(() => vm.runInContext('event', blockedSb));
  await blockedSb.selectEvent('zimowy_szwung_2026_50');
  vm.runInContext('toggleClusterMute("b:58");', blockedSb);
  assert.deepEqual([...vm.runInContext('readMutedClusters("zimowy_szwung_2026_50")', blockedSb)], ['b:58']);
  vm.runInContext('unmuteAllClusters();', blockedSb);
  assert.deepEqual([...vm.runInContext('readMutedClusters("zimowy_szwung_2026_50")', blockedSb)], []);
});
