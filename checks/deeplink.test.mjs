// Contract tests for shareable deep links (?event=...&rider=...&cut=...)
// and the "Copy link" button in verifier.html.
// Run: node --test checks/deeplink.test.mjs
import { readFileSync } from 'fs';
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
const MANIFEST = readFileSync(join(root, 'data', 'app', 'events.js'), 'utf8');
const CONFIG = readFileSync(join(root, 'data', 'app', 'event_config.js'), 'utf8');

const TARGET_EVENT = 'zimowy_szwung_2025_50';
const TARGET_BIB = '10';
const TARGET_CUT_KM = 845;

function makeEl(tag = 'div', hidden = false) {
  return {
    tag, textContent: '', innerHTML: '', value: '', hidden,
    disabled: false, checked: false, className: '', style: {}, dataset: {},
    children: [],
    classList: { add() {}, remove() {}, toggle() {} },
    setAttribute() {},
    select() {},
    focus() {},
    appendChild(c) { this.children.push(c); return c; },
    append(...cs) { this.children.push(...cs); },
    replaceChildren(...cs) { this.children = cs; },
    remove() {}, click() {}, addEventListener() {},
    querySelector() { return makeEl('span'); },
  };
}

function makeSandbox({ href = 'https://michal-fularz.github.io/coach-tommy-verifier/verifier.html', clipboardWrites = null } = {}) {
  const parsedUrl = href ? new URL(href) : null;
  const byId = new Map();
  // Mirror static HTML `hidden` attributes for elements checked before JS mutates them.
  byId.set('eventStage', makeEl('div', false));
  byId.set('copyLink', makeEl('button', true));
  byId.set('riderToggle', makeEl('button', true));
  byId.set('autoT', Object.assign(makeEl('input', false), { checked: true }));
  byId.set('tol', Object.assign(makeEl('input', false), { value: '20' }));
  byId.set('showPoints', Object.assign(makeEl('input', false), { checked: true }));

  const getEl = id => { if (!byId.has(id)) byId.set(id, makeEl()); return byId.get(id); };
  const flyToBoundsCalls = [];
  const polylines = [];

  const sandbox = {
    console,
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout,
    URL,
    URLSearchParams,
    window: { innerWidth: 1024 },
    navigator: clipboardWrites
      ? { clipboard: { writeText: txt => { clipboardWrites.push(txt); return Promise.resolve(); } } }
      : {},
    fetch: () => new Promise(() => {}),
    document: {
      head: { appendChild() {} },
      body: makeEl('body'),
      activeElement: null,
      getElementById: getEl,
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener() {},
      createTextNode: txt => txt,
      createElement(tag) {
        if (tag !== 'script') return makeEl(tag);
        const el = { remove() {} };
        Object.defineProperty(el, 'src', {
          set(v) {
            setTimeout(() => {
              let js;
              try { js = readFileSync(join(root, v), 'utf8'); }
              catch (e) { el.onerror && el.onerror(e); return; }
              vm.runInContext(js, sandbox);
              el.onload && el.onload();
            }, 0);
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
        flyTo() {},
        once() {}, on() {},
        getZoom: () => 15,
        invalidateSize() {},
      }),
      control: Object.assign(() => ({ addTo() {} }), { zoom: () => ({ addTo() {} }) }),
      tileLayer: () => ({ addTo() {} }),
      layerGroup: () => {
        const layers = new Set();
        return {
          addTo() { return this; },
          clearLayers() { layers.clear(); },
          hasLayer(l) { return layers.has(l); },
          _add(l) { layers.add(l); },
        };
      },
      polyline(coords, opts) {
        const layer = {
          coords, opts,
          addTo(group) { if (group && group._add) group._add(this); polylines.push(this); return this; },
          bindPopup() { return this; },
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
  if (parsedUrl) {
    sandbox.location = {
      href: parsedUrl.href,
      search: parsedUrl.search,
      hostname: parsedUrl.hostname,
    };
  }
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(MATCHING, sandbox);
  vm.runInContext(TRIAGE, sandbox);
  vm.runInContext(MANIFEST, sandbox);
  vm.runInContext(CONFIG, sandbox);
  vm.runInContext(APP_CODE, sandbox);
  return { sb: sandbox, getEl, flyToBoundsCalls };
}

const sleep = ms => new Promise(r => setTimeout(r, ms));
async function until(fn, ms = 5000) {
  const t0 = Date.now();
  while (!fn()) {
    if (Date.now() - t0 > ms) throw new Error('timeout waiting for condition');
    await sleep(10);
  }
}
const state = sb => vm.runInContext('({ event, currentRider, activeCutKm })', sb);

test('HTML includes hidden #copyLink button', () => {
  assert.match(html, /<button[^>]*id="copyLink"[^>]*hidden/);
});

test('buildShareUrl builds https and file URLs, rounds cut meters, and strips unrelated params', () => {
  const { sb } = makeSandbox({
    href: 'https://michal-fularz.github.io/coach-tommy-verifier/verifier.html?rating=1&utm=abc#top',
  });
  const urlRider = vm.runInContext('buildShareUrl("zimowy_szwung_2025_50", "10", null)', sb);
  assert.equal(
    urlRider,
    'https://michal-fularz.github.io/coach-tommy-verifier/verifier.html?event=zimowy_szwung_2025_50&rider=10'
  );

  const urlCut = vm.runInContext('buildShareUrl("zimowy_szwung_2025_50", "10", 845.6)', sb);
  assert.equal(
    urlCut,
    'https://michal-fularz.github.io/coach-tommy-verifier/verifier.html?event=zimowy_szwung_2025_50&rider=10&cut=846'
  );

  const urlZeroCut = vm.runInContext('buildShareUrl("zimowy_szwung_2025_50", "0", 0)', sb);
  assert.equal(
    urlZeroCut,
    'https://michal-fularz.github.io/coach-tommy-verifier/verifier.html?event=zimowy_szwung_2025_50&rider=0&cut=0'
  );

  const { sb: fileSb } = makeSandbox({
    href: 'file:///Users/test/coach-tommy-verifier/verifier.html?rating=1',
  });
  const fileUrl = vm.runInContext('buildShareUrl("grasuj_4_2026", "42", 1234.2)', fileSb);
  assert.equal(
    fileUrl,
    'file:///Users/test/coach-tommy-verifier/verifier.html?event=grasuj_4_2026&rider=42&cut=1234'
  );
});

test('normal boot without ?event= keeps Stage 1 visible and hides Copy link until a rider is selected', async () => {
  const writes = [];
  const { sb, getEl } = makeSandbox({ clipboardWrites: writes });
  await until(() => state(sb).event);
  assert.equal(state(sb).event.name, sb.window.VERIFIER_EVENT_DEFAULTS[0]);
  assert.equal(getEl('eventStage').hidden, false, 'Stage 1 must stay visible without ?event=');
  assert.equal(getEl('copyLink').hidden, true, 'Copy link must stay hidden before rider selection');

  // Selecting a rider shows Copy link and resets activeCutKm; clicking copies rider URL.
  const rider = vm.runInContext('event.riders[0]', sb);
  sb.selectRider(rider);
  assert.equal(getEl('copyLink').hidden, false, 'Copy link should show once event+rider active');
  assert.equal(state(sb).activeCutKm, null);
  getEl('copyLink').onclick();
  await sleep(10);
  assert.equal(writes.length, 1);
  assert.equal(
    writes[0],
    `https://michal-fularz.github.io/coach-tommy-verifier/verifier.html?event=${state(sb).event.name}&rider=${rider.bib}`
  );
  assert.equal(getEl('copyLink').textContent, 'Copied!');

  // Switching event resets activeCutKm and hides Copy link again.
  await sb.selectEvent(TARGET_EVENT);
  assert.equal(state(sb).currentRider, null);
  assert.equal(state(sb).activeCutKm, null);
  assert.equal(getEl('copyLink').hidden, true);
});

test('boot with ?event=<valid>&rider=<bib> hides Stage 1, loads that event, and selects that rider', async () => {
  const { sb, getEl, flyToBoundsCalls } = makeSandbox({
    href: `https://michal-fularz.github.io/coach-tommy-verifier/verifier.html?event=${TARGET_EVENT}&rider=${TARGET_BIB}`,
  });
  await until(() => state(sb).currentRider);
  assert.equal(getEl('eventStage').hidden, true, 'Stage 1 must be hidden on valid deep link');
  assert.equal(state(sb).event.name, TARGET_EVENT);
  assert.equal(String(state(sb).currentRider.bib), TARGET_BIB);
  assert.equal(state(sb).activeCutKm, null);
  assert.equal(flyToBoundsCalls.length, 0);
  assert.equal(getEl('copyLink').hidden, false);
});

test('boot with ?event=<valid>&rider=<bib>&cut=<km> flies to exact or <=50m cut and updates Copy link URL', async () => {
  const writes = [];
  const { sb, getEl, flyToBoundsCalls } = makeSandbox({
    href: `https://michal-fularz.github.io/coach-tommy-verifier/verifier.html?event=${TARGET_EVENT}&rider=${TARGET_BIB}&cut=${TARGET_CUT_KM}`,
    clipboardWrites: writes,
  });
  await until(() => flyToBoundsCalls.length > 0);
  assert.equal(getEl('eventStage').hidden, true);
  assert.equal(state(sb).event.name, TARGET_EVENT);
  assert.equal(String(state(sb).currentRider.bib), TARGET_BIB);
  assert.equal(state(sb).activeCutKm, TARGET_CUT_KM);

  getEl('copyLink').onclick();
  await sleep(10);
  assert.equal(
    writes[0],
    `https://michal-fularz.github.io/coach-tommy-verifier/verifier.html?event=${TARGET_EVENT}&rider=${TARGET_BIB}&cut=${TARGET_CUT_KM}`
  );

  // Closest match within <= 50 m (845 + 30 = 875) also flies to the 845 m cut.
  const { sb: nearSb, flyToBoundsCalls: nearCalls } = makeSandbox({
    href: `https://michal-fularz.github.io/coach-tommy-verifier/verifier.html?event=${TARGET_EVENT}&rider=${TARGET_BIB}&cut=${TARGET_CUT_KM + 30}`,
  });
  await until(() => nearCalls.length > 0);
  assert.equal(state(nearSb).activeCutKm, TARGET_CUT_KM);

  // Far cut (> 50 m away) selects rider cleanly without flying to an unrelated cut.
  const { sb: farSb, flyToBoundsCalls: farCalls } = makeSandbox({
    href: `https://michal-fularz.github.io/coach-tommy-verifier/verifier.html?event=${TARGET_EVENT}&rider=${TARGET_BIB}&cut=99999`,
  });
  await until(() => state(farSb).currentRider);
  await sleep(20);
  assert.equal(farCalls.length, 0);
  assert.equal(state(farSb).activeCutKm, null);
});

test('boot with invalid ?event=nonexistent falls back safely without throwing', async () => {
  const { sb, getEl } = makeSandbox({
    href: 'https://michal-fularz.github.io/coach-tommy-verifier/verifier.html?event=nonexistent_event&rider=10&cut=845',
  });
  await until(() => state(sb).event);
  assert.equal(state(sb).event.name, sb.window.VERIFIER_EVENT_DEFAULTS[0]);
  assert.equal(state(sb).currentRider, null);
  assert.equal(getEl('eventStage').hidden, false, 'invalid event deep link must keep Stage 1 visible');
  assert.equal(getEl('copyLink').hidden, true);
});

test('?rating=1&event=...&rider=... ignores deep links and keeps Copy link hidden', async () => {
  const { sb, getEl, flyToBoundsCalls } = makeSandbox({
    href: `https://michal-fularz.github.io/coach-tommy-verifier/verifier.html?rating=1&event=${TARGET_EVENT}&rider=${TARGET_BIB}&cut=${TARGET_CUT_KM}`,
  });
  await sleep(50);
  assert.equal(state(sb).event, null, 'rating mode must ignore ?event= deep link');
  assert.equal(state(sb).currentRider, null);
  assert.equal(flyToBoundsCalls.length, 0);
  assert.equal(getEl('copyLink').hidden, true, 'Copy link must stay hidden in rating mode');

  // Even after selecting an event+rider inside rating mode, Copy link stays hidden.
  await sb.selectEvent(TARGET_EVENT);
  const rider = vm.runInContext(`event.riders.find(r => String(r.bib) === "${TARGET_BIB}")`, sb);
  sb.selectRider(rider);
  assert.equal(getEl('copyLink').hidden, true, 'Copy link must remain hidden after selectRider in rating mode');
});
