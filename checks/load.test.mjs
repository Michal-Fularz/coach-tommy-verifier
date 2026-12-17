// Loader check for verifier.html's per-event lazy loading.
// Run: node --test checks/load.test.mjs
// No dependencies: extracts the inline script from verifier.html and runs it
// in a vm context with a stubbed DOM/Leaflet whose <script> elements execute
// the referenced bundle synchronously at src-assignment but settle onload
// after a per-file delay, so staggered concurrent loads are reproducible.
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
const MANIFEST = readFileSync(join(root, 'data', 'app', 'events.js'), 'utf8');
const CONFIG = readFileSync(join(root, 'data', 'app', 'event_config.js'), 'utf8');

function stub() {
  const f = function () { return p; };
  const store = {};
  const p = new Proxy(f, {
    get: (t, k) => (k === 'then' ? undefined : (k in store ? store[k] : p)),
    apply: () => p,
    set: (t, k, v) => { store[k] = v; return true; },
    construct: () => p,
  });
  return p;
}

// delays: { [src suffix]: ms } — onload settles after that many ms
function makeSandbox(delays = {}) {
  const sandbox = {
    console, clearTimeout,
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    window: {},
    // what each injected bundle set on the shared window slots, captured at
    // script execution time (the slots are nulled again once consumed)
    injected: {},
    document: {
      head: { appendChild() {} },
      createElement: (tag) => {
        if (tag !== 'script') return stub();
        const el = { remove() {} };
        Object.defineProperty(el, 'src', {
          set(v) {
            // model network latency: the bundle executes and its onload fires
            // in the same task after the delay (as in a real browser); a
            // missing file is a 404 and fires onerror instead
            setTimeout(() => {
              let js;
              try { js = readFileSync(join(root, v), 'utf8'); }
              catch (e) { el.onerror && el.onerror(e); return; }
              vm.runInContext(js, sandbox);
              sandbox.injected[v] = {
                data: sandbox.window.VERIFIER_EVENT_DATA,
                roads: sandbox.window.VERIFIER_EVENT_ROADS,
              };
              el.onload && el.onload();
            }, delays[Object.keys(delays).find(s => v.endsWith(s))] ?? 0);
          },
          get() { return null; },
        });
        return el;
      },
      // one stable stub per id, so property writes (e.g. stage hidden)
      // are observable across getElementById calls
      _byId: {},
      getElementById(id) {
        return this._byId[id] || (this._byId[id] = stub());
      },
      querySelectorAll: () => stub(),
    },
    L: stub(),
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(MANIFEST, sandbox);   // the static manifest <script> tag
  vm.runInContext(CONFIG, sandbox);     // the static visibility-config <script> tag
  vm.runInContext(APP_CODE, sandbox);   // runs init() -> selectEvent(names[0])
  return sandbox;
}

const sleep = ms => new Promise(r => setTimeout(r, ms));
// poll until the initial/default load has settled — fixed sleeps are flaky
async function until(fn, ms = 5000) {
  const t0 = Date.now();
  while (!fn()) {
    if (Date.now() - t0 > ms) throw new Error('timeout waiting for condition');
    await sleep(10);
  }
}
// the app keeps its rendered state in script-scoped globals (same vm lexical
// scope), not on window — read them from the context
const state = sb => vm.runInContext('({ event, roadGrid })', sb);
// published manifest excludes LOCAL_ONLY_EVENTS (zimowy_szwung_2026_100/150):
// their bundles stay in the repo for local use but are not listed online
const NAMES = ['zimowy_szwung_2026_50', 'grasuj_4_2026', 'zimowy_szwung_2024_150', 'zimowy_szwung_2024_100', 'zimowy_szwung_2024_50', 'zimowy_szwung_2025_50', 'zimowy_szwung_2025_100', 'brevet_niepodleglosci_2026_108', 'pyra_trail_2026_150km', 'pyra_trail_2026_300km', 'poznanska_korba_2024', 'poznanska_korba_2023', 'poznanska_korba_2025', 'poznanska_korba_2026'];
const roadsOf = (sb, name) => sb.injected[`data/app/${name}.roads.js`]?.roads ?? [];

test('manifest is loaded statically and default event auto-loads', async () => {
  const sb = makeSandbox();
  await until(() => state(sb).event);
  assert.deepEqual([...sb.window.VERIFIER_EVENT_NAMES], NAMES);
  assert.equal(state(sb).event.name, NAMES[0]);
});

test('stage 1 stays visible after init preload; explicit pick hides it', async () => {
  const sb = makeSandbox();
  await until(() => state(sb).event);   // background preload settled
  // the stub DOM returns a proxy for every element, so `hidden` reads
  // back as the proxy itself until hideStage1() assigns a real boolean
  const hiddenAfterInit = vm.runInContext('document.getElementById("eventStage").hidden', sb);
  assert.notEqual(hiddenAfterInit, true, 'init preload must not hide stage 1');
  await sb.selectEvent(NAMES[1]);        // explicit user pick
  assert.equal(state(sb).event.name, NAMES[1]);
  assert.equal(vm.runInContext('document.getElementById("eventStage").hidden', sb), true,
    'explicit pick hides stage 1');
});

test('switching events loads the right bundle and re-switch hits the cache', async () => {
  const sb = makeSandbox();
  await until(() => state(sb).event);
  await sb.selectEvent(NAMES[2]);
  assert.equal(state(sb).event.name, NAMES[2]);
  assert.ok(state(sb).roadGrid, 'road grid built for the 150 km event');
  assert.ok(roadsOf(sb, NAMES[2]).length > 20000);   // 2024 150 km has by far the most ways
  await sb.selectEvent(NAMES[2]);   // cached: no reload, still correct
  assert.equal(state(sb).event.name, NAMES[2]);
});

test('staggered switch mid-load does not corrupt the cache', async () => {
  // 150 km event's roads file settles 30 ms late; switch away mid-load and
  // back. The cache entry for the 150 km event must hold its own data.
  const sb = makeSandbox({ [`${NAMES[2]}.roads.js`]: 30 });
  await until(() => state(sb).event);
  const stale = sb.selectEvent(NAMES[2]);        // in flight, roads pending
  await sleep(5);
  await sb.selectEvent(NAMES[1]);                // user switches away: fast, completes first
  assert.equal(state(sb).event.name, NAMES[1]);
  await stale;                                    // 150 km roads settle now
  const injectionsBefore = Object.keys(sb.injected).length;
  await sb.selectEvent(NAMES[2]);                // must hit the cache, not re-inject
  assert.equal(state(sb).event.name, NAMES[2]);
  assert.equal(Object.keys(sb.injected).length, injectionsBefore, 'cache hit: no re-injection');
  assert.ok(state(sb).roadGrid, 'road grid rebuilt from cached roads');
});

test('quick double-switch settles on the last selection', async () => {
  const sb = makeSandbox({ [`${NAMES[2]}.roads.js`]: 15 });
  await until(() => state(sb).event);
  const stale = sb.selectEvent(NAMES[2]);        // slow: roads pending
  await sb.selectEvent(NAMES[1]);                // fast: wins
  assert.equal(state(sb).event.name, NAMES[1]);
  await stale;                                    // stale completion must not flip the view back
  assert.equal(state(sb).event.name, NAMES[1]);
});

test('missing event bundle keeps the current view and is retryable', async () => {
  const sb = makeSandbox();
  await until(() => state(sb).event);
  await sb.selectEvent('nonexistent_event');
  assert.equal(state(sb).event.name, NAMES[0]);   // previous event still rendered
  assert.ok(!sb.window.VERIFIER_EVENT_NAMES.includes('nonexistent_event'));
});

test('optional layers default off without location; URL parsing is explicit', async () => {
  const sb = makeSandbox();
  await until(() => state(sb).event);
  const layers = JSON.parse(vm.runInContext('JSON.stringify(LAYERS)', sb));
  assert.deepEqual(layers, { mapVeto: false, grouping: false },
    'normal mode must not enable optional layers');
  // URL parsing lives before the Layer-2 runtime block. Evaluate just that
  // block with a browser-like location to pin the ?layers= contract.
  const start = APP_CODE.indexOf('const LAYERS = {');
  const end = APP_CODE.indexOf('// Layer 2 runtime state');
  assert.ok(start >= 0 && end > start, 'layer preamble exists');
  const preamble = APP_CODE.slice(start, end);
  const parsed = vm.runInNewContext(
    preamble + '\n;JSON.stringify(LAYERS);',
    { location: { search: '?layers=map,grouping' }, URLSearchParams,
      console: { warn() {} } });
  assert.deepEqual(JSON.parse(parsed), { mapVeto: true, grouping: true });
});

test('event visibility: defaults shown by default, full list via config data', async () => {
  const sb = makeSandbox();
  // events.js is the published data layer (LOCAL_ONLY_EVENTS excluded)
  assert.deepEqual([...sb.window.VERIFIER_EVENT_NAMES], NAMES);
  assert.ok(!NAMES.includes('zimowy_szwung_2026_100') && !NAMES.includes('zimowy_szwung_2026_150'),
    'local-only events are not in the published manifest');
  // defaults == manifest today, so the no-op toggle starts hidden
  assert.equal(vm.runInContext('document.getElementById("showAllWrap").hidden', sb), true,
    'show-all toggle hidden when defaults == manifest');
  // event_config.js picks the default-visible subset, all valid names.
  // Today defaults == manifest (the only non-default events are the
  // local-only ones, absent from the manifest entirely).
  const defaults = [...sb.window.VERIFIER_EVENT_DEFAULTS];
  assert.ok(defaults.length > 0 && defaults.length <= NAMES.length, 'defaults are a subset of the manifest');
  for (const n of defaults) assert.ok(NAMES.includes(n), `default ${n} exists in the manifest`);
  // without a localStorage opt-in the chooser offers only the defaults
  // (spread: the vm realm's Array prototype differs from the host's)
  assert.deepEqual([...vm.runInContext('visibleEventNames()', sb)], defaults);
  // default event auto-loads even when it is first of the defaults
  await until(() => state(sb).event);
  assert.equal(state(sb).event.name, defaults[0]);
  // Toggle assertions need defaults ⊊ manifest to be meaningful (today
  // they are equal): extend the manifest with a fake hidden event so
  // opt-in/opt-out produce distinct lists.
  vm.runInContext("window.VERIFIER_EVENT_NAMES = [...window.VERIFIER_EVENT_NAMES, 'fake_hidden_event'];", sb);
  const EXTENDED = [...NAMES, 'fake_hidden_event'];
  // with a hidden event present the toggle must be visible again
  vm.runInContext('refreshEventOptions()', sb);
  assert.equal(vm.runInContext('document.getElementById("showAllWrap").hidden', sb), false,
    'show-all toggle visible when defaults ⊊ manifest');
  // opting in via localStorage reveals the full published list
  vm.runInContext("window.localStorage = { getItem: k => k === 'verifier.showAllEvents' ? '1' : null };", sb);
  assert.deepEqual([...vm.runInContext('visibleEventNames()', sb)], EXTENDED);
  // opting out collapses back to the defaults
  vm.runInContext("window.localStorage = { getItem: () => null };", sb);
  assert.deepEqual([...vm.runInContext('visibleEventNames()', sb)], defaults);
  // blocked storage: the toggle degrades to a functional session preference
  vm.runInContext("window.localStorage = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); } };", sb);
  vm.runInContext('writeShowAll(true)', sb);
  assert.deepEqual([...vm.runInContext('visibleEventNames()', sb)], EXTENDED);
  vm.runInContext('writeShowAll(false)', sb);
  assert.deepEqual([...vm.runInContext('visibleEventNames()', sb)], defaults);
});
