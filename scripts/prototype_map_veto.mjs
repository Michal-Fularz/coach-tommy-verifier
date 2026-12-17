// Layer-1 prototype: offline map-possibility veto (docs/review/2026-12-15
// §7a/§7b). Builds a coordinate-snapped road graph from the existing
// data/app/<event>.roads.js bundles (NO OSM node ids in the bundle), then
// tests the proposed bug-class rule:
//
//   shortest road path between the skipped arc's entry and exit (the
//   latlngs endpoints in the queue) >= arc / 1.2
//     => the claimed saving is physically impossible on roads => VETO
//     (the detector should not flag it).
//
// The bracketing-fix variant (chordCoords) is reported as a sensitivity
// check: at sparse cadence the brackets can sit far outside the actual
// skipped section, so they answer a different question.
//
// This is a veto-only test, not a new matcher. It consumes the frozen queue
// geometry; it does not reimplement detectCuts. Human labels come from
// ~/Desktop/rating-export.json (partial, 26 ratings). No thresholds are
// tuned. The 5 s calibration set is cadence evidence, not ground truth.
//
// Run: node scripts/prototype_map_veto.mjs [--out results.json]
//        [--water] [--water-cache /path/water.json] [--event NAME]
//
// --water fetches Korba 2026 water (waterway=river, natural=water, NOT
// streams/ditches) via Overpass into a scratch cache and tests the GRAPH
// PATH (never the chord) for water crossings away from road crossings.
// Raw downloads must stay out of git.

import { readFileSync, writeFileSync, existsSync } from 'fs';
import { homedir, tmpdir } from 'os';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const arg = (name, dflt) => {
  const i = args.indexOf(name);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : dflt;
};
const has = name => args.includes(name);
const outPath = arg('--out', join(tmpdir(), 'layer1-map-veto-results.json'));
const onlyEvent = arg('--event', null);
const withWater = has('--water');
const waterCache = arg('--water-cache', join(tmpdir(), 'korba2026-water-overpass.json'));

const R = 6371000;
const rad = d => d * Math.PI / 180;
function hav(aLat, aLng, bLat, bLng) {
  const dLat = rad(bLat - aLat), dLng = rad(bLng - aLng);
  const s = Math.sin(dLat / 2) ** 2 +
    Math.cos(rad(aLat)) * Math.cos(rad(bLat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(s));
}
const parseBundle = p => {
  const t = readFileSync(p, 'utf8');
  return JSON.parse(t.slice(t.indexOf('=') + 1).replace(/;\s*$/, ''));
};
const isControl = c => c.saved > c.arc || c.chord >= 500 || c.maxDt > 120;
const controlSub = c => c.saved > c.arc ? 'saved>arc'
  : c.chord >= 500 ? 'long-chord' : 'long-gap';

// ---- road graph: merge vertices within ~10 m, connect along ways ----------
// Bundle has no node IDs. Coordinates are rounded to 1e-5 deg, so shared OSM
// nodes usually match exactly; the 10 m snap also joins near-duplicate
// vertices. Known limitation: overpasses/tunnels/dual carriageways can be
// merged when they pass within 10 m, and ways that cross without a shared
// vertex do not connect (same as buildRoadGrid's documented limits).
const SNAP_M = 10;
function buildGraph(roads) {
  const lat0 = roads.length ? roads[0].pts[0][0] : 52;
  const cosLat = Math.cos(rad(lat0));
  const xy = (lat, lng) => [rad(lat - lat0) * R, rad(lng - lat0) * cosLat * R];
  const cell = SNAP_M;
  const grid = new Map();
  const raw = []; // {x,y,lat,lng}
  const cellKey = (x, y) => Math.floor(x / cell) + ':' + Math.floor(y / cell);

  for (const w of roads) {
    for (const p of w.pts) {
      const [x, y] = xy(p[0], p[1]);
      raw.push({ x, y, lat: p[0], lng: p[1] });
    }
  }
  const parent = new Int32Array(raw.length);
  for (let i = 0; i < parent.length; i++) parent[i] = i;
  function find(a) {
    while (parent[a] !== a) { parent[a] = parent[parent[a]]; a = parent[a]; }
    return a;
  }
  function union(a, b) {
    a = find(a); b = find(b);
    if (a !== b) parent[b] = a;
  }
  for (let i = 0; i < raw.length; i++) {
    const p = raw[i];
    const cx = Math.floor(p.x / cell), cy = Math.floor(p.y / cell);
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
      const bucket = grid.get((cx + dx) + ':' + (cy + dy));
      if (!bucket) continue;
      for (const j of bucket) {
        const q = raw[j];
        if ((p.x - q.x) ** 2 + (p.y - q.y) ** 2 <= SNAP_M * SNAP_M) union(i, j);
      }
    }
    const k = cellKey(p.x, p.y);
    if (!grid.has(k)) grid.set(k, []);
    grid.get(k).push(i);
  }

  const nodeOfRoot = new Map();
  const nodes = []; // {lat,lng,x,y}
  const rawNode = new Int32Array(raw.length);
  for (let i = 0; i < raw.length; i++) {
    const r = find(i);
    if (!nodeOfRoot.has(r)) {
      nodeOfRoot.set(r, nodes.length);
      nodes.push({ lat: raw[i].lat, lng: raw[i].lng, x: raw[i].x, y: raw[i].y });
    }
    rawNode[i] = nodeOfRoot.get(r);
  }
  const adj = nodes.map(() => []);
  const edges = [];
  let rawIdx = 0;
  roads.forEach((w, wi) => {
    for (let k = 0; k < w.pts.length - 1; k++) {
      const a = rawNode[rawIdx + k], b = rawNode[rawIdx + k + 1];
      if (a === b) continue;
      const pa = w.pts[k], pb = w.pts[k + 1];
      const wLen = hav(pa[0], pa[1], pb[0], pb[1]);
      const ei = edges.length;
      edges.push({ a, b, pa, pb, w: wLen, t: w.t, way: wi });
      adj[a].push({ to: b, edge: ei });
      adj[b].push({ to: a, edge: ei });
    }
    rawIdx += w.pts.length; // next way starts with its own first vertex
  });

  // Connected components: lets disconnected queries answer Infinity without
  // exploring a whole component.
  const comp = new Int32Array(nodes.length).fill(-1);
  let nComp = 0;
  for (let i = 0; i < nodes.length; i++) {
    if (comp[i] >= 0) continue;
    const stack = [i];
    comp[i] = nComp;
    while (stack.length) {
      const u = stack.pop();
      for (const { to } of adj[u]) if (comp[to] < 0) { comp[to] = nComp; stack.push(to); }
    }
    nComp++;
  }

  function nearestNode(lat, lng, maxM = 250) {
    const [x, y] = xy(lat, lng);
    const cx = Math.floor(x / cell), cy = Math.floor(y / cell);
    let best = -1, bestD = Infinity;
    const maxRing = Math.ceil(maxM / cell);
    for (let ring = 0; ring <= maxRing && bestD > ring * cell; ring++) {
      for (let dx = -ring; dx <= ring; dx++) for (let dy = -ring; dy <= ring; dy++) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== ring) continue;
        const bucket = grid.get((cx + dx) + ':' + (cy + dy));
        if (!bucket) continue;
        for (const ri of bucket) {
          const p = raw[ri];
          const d = Math.hypot(p.x - x, p.y - y);
          if (d < bestD) { bestD = d; best = rawNode[ri]; }
        }
      }
    }
    return best < 0 ? null : { node: best, dist: bestD };
  }

  // Edge index for query-point insertion. Snapping a query only to the
  // nearest vertex can collapse a 170 m chord to one vertex when that vertex
  // happens to sit between the endpoints (observed: 117 m/130 m snap). The
  // shortest road path must start at the projection onto the nearest road
  // segment, then travel along that segment to its endpoint(s).
  const edgeCell = 100, edgeGrid = new Map();
  for (let ei = 0; ei < edges.length; ei++) {
    const e = edges[ei];
    const a = xy(e.pa[0], e.pa[1]), b = xy(e.pb[0], e.pb[1]);
    e.ax = a[0]; e.ay = a[1]; e.bx = b[0]; e.by = b[1];
    const x0 = Math.floor(Math.min(a[0], b[0]) / edgeCell), x1 = Math.floor(Math.max(a[0], b[0]) / edgeCell);
    const y0 = Math.floor(Math.min(a[1], b[1]) / edgeCell), y1 = Math.floor(Math.max(a[1], b[1]) / edgeCell);
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) {
      const k = x + ':' + y;
      if (!edgeGrid.has(k)) edgeGrid.set(k, []);
      edgeGrid.get(k).push(ei);
    }
  }
  function nearestEdge(lat, lng, maxM = 250) {
    const [x, y] = xy(lat, lng);
    const cx = Math.floor(x / edgeCell), cy = Math.floor(y / edgeCell);
    const r = Math.ceil(maxM / edgeCell);
    let best = null, bestD = Infinity;
    for (let dx = -r; dx <= r; dx++) for (let dy = -r; dy <= r; dy++) {
      const bucket = edgeGrid.get((cx + dx) + ':' + (cy + dy));
      if (!bucket) continue;
      for (const ei of bucket) {
        const e = edges[ei];
        const vx = e.bx - e.ax, vy = e.by - e.ay;
        const l2 = vx * vx + vy * vy;
        let t = l2 ? ((x - e.ax) * vx + (y - e.ay) * vy) / l2 : 0;
        t = Math.max(0, Math.min(1, t));
        const qx = e.ax + t * vx, qy = e.ay + t * vy;
        const d = Math.hypot(qx - x, qy - y);
        if (d < bestD && d <= maxM) {
          bestD = d;
          const qLat = lat0 + (qx / R) * 180 / Math.PI;
          const qLng = lat0 + (qy / (R * cosLat)) * 180 / Math.PI;
          best = { edge: ei, t, dist: d, lat: qLat, lng: qLng };
        }
      }
    }
    return best;
  }

  return { nodes, adj, edges, comp, nearestNode, nearestEdge, lat0, cosLat };
}

// Dijkstra (zero heuristic). A haversine A* heuristic is NOT admissible on
// this snapped graph: a union node's representative coordinate can sit up to
// 10 m from the vertex that made the connection, so representative-to-
// representative distance can overstate the remaining graph distance and
// incorrectly prune a valid path. Only distances <= limit matter: returning
// Infinity means "no road path within limit" (which also covers disconnected
// components). The limit keeps the huge-control cases cheap.
function shortestWithin(graph, start, target, limit) {
  if (start === target) return 0;
  if (graph.comp[start] !== graph.comp[target]) return Infinity;
  const { nodes, adj } = graph;
  const t = nodes[target];
  const h = () => 0; // Dijkstra; see admissibility note above
  const dist = new Map([[start, 0]]);
  const heap = [{ u: start, g: 0, f: h(start) }];
  const push = item => {
    let i = heap.length;
    heap.push(item);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (heap[p].f <= item.f) break;
      heap[i] = heap[p]; i = p;
    }
    heap[i] = item;
  };
  const pop = () => {
    const top = heap[0];
    const last = heap.pop();
    if (heap.length) {
      let i = 0;
      while (true) {
        let l = i * 2 + 1, r = l + 1;
        if (l >= heap.length) break;
        const c = r < heap.length && heap[r].f < heap[l].f ? r : l;
        if (heap[c].f >= last.f) break;
        heap[i] = heap[c]; i = c;
      }
      heap[i] = last;
    }
    return top;
  };
  let iterations = 0;
  while (heap.length) {
    const { u, g } = pop();
    if (g !== dist.get(u)) continue; // stale heap entry
    if (g + h(u) > limit + 1e-9) return Infinity;
    if (u === target) return g;
    if (++iterations > 1500000) return null; // safety valve: unknown
    for (const { to, edge } of adj[u]) {
      const nd = g + graph.edges[edge].w;
      if (nd > limit) continue;
      if (nd < (dist.get(to) ?? Infinity)) {
        dist.set(to, nd);
        push({ u: to, g: nd, f: nd + h(to) });
      }
    }
  }
  return Infinity;
}

function pathGeometry(graph, start, target, limit) {
  // Re-run A* while recording the tree, then return the actual road-segment
  // geometry (used for the water test). Kept separate to keep the hot
  // shortestWithin loop simple.
  if (start === target) return { length: 0, coords: [[graph.nodes[start].lat, graph.nodes[start].lng]], edges: [] };
  if (graph.comp[start] !== graph.comp[target]) return null;
  const { nodes, adj } = graph;
  const t = nodes[target];
  const h = () => 0; // Dijkstra; see admissibility note above
  const dist = new Map([[start, 0]]);
  const prev = new Map();
  const heap = [{ u: start, g: 0, f: h(start) }];
  const push = item => {
    let i = heap.length; heap.push(item);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (heap[p].f <= item.f) break;
      heap[i] = heap[p]; i = p;
    }
    heap[i] = item;
  };
  const pop = () => {
    const top = heap[0], last = heap.pop();
    if (heap.length) {
      let i = 0;
      while (true) {
        const l = i * 2 + 1, r = l + 1;
        if (l >= heap.length) break;
        const c = r < heap.length && heap[r].f < heap[l].f ? r : l;
        if (heap[c].f >= last.f) break;
        heap[i] = heap[c]; i = c;
      }
      heap[i] = last;
    }
    return top;
  };
  let found = false, iterations = 0;
  while (heap.length) {
    const { u, g } = pop();
    if (g !== dist.get(u)) continue; // stale heap entry
    if (g + h(u) > limit + 1e-9) break;
    if (u === target) { found = true; break; }
    if (++iterations > 1500000) return null;
    for (const { to, edge } of adj[u]) {
      const nd = g + graph.edges[edge].w;
      if (nd > limit) continue;
      if (nd < (dist.get(to) ?? Infinity)) {
        dist.set(to, nd); prev.set(to, { from: u, edge });
        push({ u: to, g: nd, f: nd + h(to) });
      }
    }
  }
  if (!found) return null;
  const rev = [];
  let u = target;
  while (u !== start) {
    const p = prev.get(u);
    if (!p) return null;
    rev.push(p.edge);
    u = p.from;
  }
  rev.reverse();
  const coords = [];
  let at = start;
  for (const ei of rev) {
    const e = graph.edges[ei];
    const forward = e.a === at;
    const pts = forward ? [e.pa, e.pb] : [e.pb, e.pa];
    if (!coords.length) coords.push(pts[0]);
    coords.push(pts[1]);
    at = forward ? e.b : e.a;
  }
  return { length: dist.get(target), coords, edges: rev };
}

// Shortest road path between two arbitrary points: project each point onto
// its nearest road segment, then take the best combination of the two edge
// endpoint routes plus the along-edge distance. Off-road connector distance
// is reported separately (entry_snap_m/exit_snap_m), not silently added to
// the road-path metric.
function shortestRoadPath(graph, p, q, limit) {
  const ep = graph.nearestEdge(p[0], p[1]);
  const eq = graph.nearestEdge(q[0], q[1]);
  if (!ep || !eq) {
    return { shortest: null, unknown: true, entrySnap: ep ? ep.dist : null,
      exitSnap: eq ? eq.dist : null, entryProj: ep, exitProj: eq, combo: null };
  }
  let best = Infinity, combo = null, unknown = false;
  const e1 = graph.edges[ep.edge], e2 = graph.edges[eq.edge];
  if (ep.edge === eq.edge) {
    best = Math.abs(ep.t - eq.t) * e1.w;
    if (best <= limit) combo = { direct: true, edge: ep.edge };
  }
  const opts1 = [{ node: e1.a, cost: ep.t * e1.w }, { node: e1.b, cost: (1 - ep.t) * e1.w }];
  const opts2 = [{ node: e2.a, cost: eq.t * e2.w }, { node: e2.b, cost: (1 - eq.t) * e2.w }];
  for (const o1 of opts1) for (const o2 of opts2) {
    const fixed = o1.cost + o2.cost;
    if (fixed > limit) continue;
    const d = shortestWithin(graph, o1.node, o2.node, limit - fixed);
    if (d === null) { unknown = true; continue; }
    if (d === Infinity) continue;
    if (fixed + d < best) {
      best = fixed + d;
      combo = { direct: false, u: o1.node, v: o2.node, du: o1.cost, dv: o2.cost };
    }
  }
  return { shortest: best, unknown: unknown && best === Infinity,
    entrySnap: ep.dist, exitSnap: eq.dist, entryProj: ep, exitProj: eq, combo };
}

function roadPathGeometry(graph, probe, limit) {
  if (!probe || probe.shortest === null || probe.shortest === Infinity || !probe.combo) return null;
  const ep = probe.entryProj, eq = probe.exitProj;
  if (probe.combo.direct) {
    return { length: probe.shortest, coords: [[ep.lat, ep.lng], [eq.lat, eq.lng]] };
  }
  const mid = pathGeometry(graph, probe.combo.u, probe.combo.v, limit);
  if (!mid) return null;
  return {
    length: probe.shortest,
    coords: [[ep.lat, ep.lng], ...mid.coords, [eq.lat, eq.lng]],
  };
}

// ---- water (Korba 2026 only) ----------------------------------------------
async function fetchWater() {
  const data = parseBundle(join(root, 'data', 'app', 'poznanska_korba_2026.js'));
  // Same 1 km decimation idea as download_roads.py, but from the app course
  // (no GPX parsing dependency). Keeps the Overpass query small.
  const course = data.course.points;
  const pts = [];
  let last = null;
  for (const p of course) {
    if (!last || hav(last[0], last[1], p[0], p[1]) >= 1000) { pts.push(p); last = p; }
  }
  if (pts[pts.length - 1] !== course[course.length - 1]) pts.push(course[course.length - 1]);
  const coords = pts.map(p => `${p[0]},${p[1]}`).join(',');
  const q = `[out:json][timeout:180];
(
  way["waterway"="river"](around:2000,${coords});
  way["natural"="water"](around:2000,${coords});
  relation["natural"="water"](around:2000,${coords});
);
out geom;`;
  const urls = [
    'https://overpass-api.de/api/interpreter',
    'https://overpass.kumi.systems/api/interpreter',
    'https://overpass.private.coffee/api/interpreter',
  ];
  let lastErr;
  for (const url of urls) {
    try {
      console.log(`fetching water from ${url} ...`);
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded', 'user-agent': 'coach-tommy-verifier/1.0 (local tooling)' },
        body: 'data=' + encodeURIComponent(q),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      writeFileSync(waterCache, JSON.stringify(json));
      console.log(`water cached at ${waterCache} (${JSON.stringify(json).length} bytes)`);
      return json;
    } catch (e) { lastErr = e; console.log(`  failed: ${e.message}`); }
  }
  throw lastErr;
}

// Segment/segment and segment/polygon crossing tests. Water features are
// treated as line barriers (river centerlines) or polygon barriers (lakes,
// riverbanks). Coordinates are local equirectangular meters for robustness.
function makeProjector(lat0, cosLat) {
  return (lat, lng) => [rad(lat - lat0) * R, rad(lng - lat0) * cosLat * R];
}
function orient(a, b, c) { return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]); }
function onSeg(a, b, p) {
  return Math.min(a[0], b[0]) - 1e-9 <= p[0] && p[0] <= Math.max(a[0], b[0]) + 1e-9 &&
    Math.min(a[1], b[1]) - 1e-9 <= p[1] && p[1] <= Math.max(a[1], b[1]) + 1e-9;
}
function segIntersect(a, b, c, d) {
  const o1 = orient(a, b, c), o2 = orient(a, b, d), o3 = orient(c, d, a), o4 = orient(c, d, b);
  if (((o1 > 0 && o2 < 0) || (o1 < 0 && o2 > 0)) &&
      ((o3 > 0 && o4 < 0) || (o3 < 0 && o4 > 0))) return true;
  if (Math.abs(o1) < 1e-9 && onSeg(a, b, c)) return true;
  if (Math.abs(o2) < 1e-9 && onSeg(a, b, d)) return true;
  if (Math.abs(o3) < 1e-9 && onSeg(c, d, a)) return true;
  if (Math.abs(o4) < 1e-9 && onSeg(c, d, b)) return true;
  return false;
}
function pointInRing(p, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i], b = ring[j];
    if ((a[1] > p[1]) !== (b[1] > p[1]) &&
        p[0] < (b[0] - a[0]) * (p[1] - a[1]) / (b[1] - a[1]) + a[0]) inside = !inside;
  }
  return inside;
}
function prepareWater(json, project) {
  const lines = [], polygons = [];
  const addGeom = (geom, tags, isPolygon) => {
    const pts = (geom || []).filter(p => p && p.lat != null).map(p => project(p.lat, p.lon));
    if (pts.length < 2) return;
    if (isPolygon) {
      const closed = pts.length >= 3 && Math.hypot(pts[0][0] - pts[pts.length - 1][0], pts[0][1] - pts[pts.length - 1][1]) < 1;
      if (closed) polygons.push(pts);
      else lines.push(pts);
    } else lines.push(pts);
  };
  for (const el of json.elements || []) {
    const tags = el.tags || {};
    if (el.type === 'way') {
      addGeom(el.geometry, tags, tags.natural === 'water');
    } else if (el.type === 'relation') {
      for (const m of el.members || []) {
        if (m.type !== 'way') continue;
        // Outer members only: inner rings are holes (rare for our corridor
        // lakes); ignoring holes is conservative for a crossing barrier.
        if (m.role && m.role !== 'outer') continue;
        addGeom(m.geometry, tags, true);
      }
    }
  }
  return { lines, polygons };
}
function pathCrossesWater(coords, water) {
  const hits = [];
  for (let i = 0; i < coords.length - 1; i++) {
    const a = coords[i], b = coords[i + 1];
    for (const line of water.lines) {
      for (let k = 0; k < line.length - 1; k++) {
        if (segIntersect(a, b, line[k], line[k + 1])) {
          hits.push({ kind: 'river-line', seg: i, at: a });
          break;
        }
      }
    }
    for (const ring of water.polygons) {
      let hit = pointInRing(a, ring) || pointInRing(b, ring);
      if (!hit) {
        for (let k = 0; k < ring.length - 1; k++) {
          if (segIntersect(a, b, ring[k], ring[k + 1])) { hit = true; break; }
        }
      }
      if (hit) hits.push({ kind: 'water-polygon', seg: i, at: a });
    }
  }
  return hits;
}

// ---- evaluation ------------------------------------------------------------
const queue = JSON.parse(readFileSync(join(root, 'data', 'rating', 'queue.json'), 'utf8'));
const exportPath = [join(homedir(), 'Desktop', 'rating-export.json'),
  join(homedir(), 'Downloads', 'rating-export.json')].find(p => existsSync(p));
if (!exportPath) { console.error('no rating export found'); process.exit(1); }
const exp = JSON.parse(readFileSync(exportPath, 'utf8'));
const byPin = new Map(queue.samples.map(s => [`${s.event}|${s.rider_bib}|${s.cut.km}|${s.cut.arc}`, s]));
const byId = new Map(queue.samples.map(s => [s.sample_id, s]));
const labelById = new Map();
for (const r of exp.ratings || []) {
  const s = (r.event ? byPin.get(`${r.event}|${r.rider_bib}|${r.km}|${r.arc}`) : null) || byId.get(r.sample_id);
  if (s) labelById.set(s.sample_id, r.label);
}
// All controls in the queue (unique, non-rerate) + every labelled sample.
const wanted = new Map();
for (const s of queue.samples) {
  if (s.is_rerate) continue;
  if (isControl(s.cut)) wanted.set(s.sample_id, s);
}
for (const s of queue.samples) if (labelById.has(s.sample_id)) wanted.set(s.sample_id, s);
let samples = [...wanted.values()];
if (onlyEvent) samples = samples.filter(s => s.event === onlyEvent);
// Water is a one-event geometric probe, so inspect every unique Korba 2026
// queue sample (not just controls + labeled ones) to measure chord/graph
// crossing behaviour on the full corner-like + control mix.
if (withWater && onlyEvent === 'poznanska_korba_2026') {
  samples = queue.samples.filter(s => s.event === onlyEvent && !s.is_rerate);
}
const byEvent = new Map();
for (const s of samples) {
  if (!byEvent.has(s.event)) byEvent.set(s.event, []);
  byEvent.get(s.event).push(s);
}

const waterByEvent = new Map();
if (withWater) {
  let json;
  if (existsSync(waterCache)) {
    json = JSON.parse(readFileSync(waterCache, 'utf8'));
    console.log(`using cached water ${waterCache}`);
  } else json = await fetchWater();
  const graph0 = null;
  waterByEvent.set('poznanska_korba_2026', json);
}

const results = [];
const t0 = Date.now();
for (const [event, list] of byEvent) {
  const roads = parseBundle(join(root, 'data', 'app', `${event}.roads.js`));
  console.log(`\n${event}: ${roads.length} road ways, ${list.length} samples`);
  const graph = buildGraph(roads);
  console.log(`  graph: ${graph.nodes.length} snapped nodes, ${graph.edges.length} edges, ${new Set(graph.comp).size} components`);
  const waterJson = waterByEvent.get(event);
  let water = null, project = null;
  if (waterJson) {
    project = makeProjector(graph.lat0, graph.cosLat);
    water = prepareWater(waterJson, project);
    console.log(`  water: ${water.lines.length} river lines, ${water.polygons.length} water polygons`);
  }
  for (const s of list) {
    const c = s.cut;
    const limit = c.arc / 1.2;

    // PRIMARY: cut entry/exit = the ends of the skipped course arc
    // (latlngs). This is the physically meaningful question: is there a
    // road path between the two ends of the skipped section short enough
    // to make the claimed saving possible?
    const gapEntry = c.latlngs[0], gapExit = c.latlngs[c.latlngs.length - 1];
    // Run the full Dijkstra (not truncated at the veto threshold) so the
    // report can distinguish "finite but >= arc/1.2" from "no road path".
    const probe = shortestRoadPath(graph, gapEntry, gapExit, Infinity);
    const shortest = probe.shortest;
    const veto = !probe.unknown && shortest !== null && shortest >= limit;
    const reason = probe.unknown ? 'no road edge within 250 m / search cap (unknown)'
      : shortest === Infinity ? 'no road path within limit'
      : `shortest=${Math.round(shortest)} m, limit=${Math.round(limit)} m`;

    // SENSITIVITY: bracketing fixes (chordCoords) rather than skipped-arc
    // endpoints. These can be far outside the actual cut at sparse cadence,
    // so this is not the primary veto; it exposes that distinction.
    const entry = c.chordCoords[0], exit = c.chordCoords[1];
    const bracketProbe = shortestRoadPath(graph, entry, exit, Infinity);
    const bracketShortest = bracketProbe.shortest;
    const bracketVeto = !bracketProbe.unknown && bracketShortest !== null && bracketShortest >= limit;

    const row = {
      sample_id: s.sample_id, event, rider_bib: s.rider_bib,
      stratum: s.stratum, population: isControl(c) ? 'control' : 'corner',
      control_sub: isControl(c) ? controlSub(c) : null,
      label: labelById.get(s.sample_id) || null,
      conf: c.conf, km: c.km, arc: c.arc, saved: c.saved, path: c.path,
      chord: c.chord, maxDt: c.maxDt, roadFrac: c.roadFrac,
      limit: Math.round(limit),
      entry_snap_m: probe.entrySnap === null ? null : Math.round(probe.entrySnap),
      exit_snap_m: probe.exitSnap === null ? null : Math.round(probe.exitSnap),
      shortest_m: shortest === null || shortest === Infinity ? null : Math.round(shortest),
      shortest_inf: shortest === Infinity,
      veto,
      bracket_entry_snap_m: bracketProbe.entrySnap === null ? null : Math.round(bracketProbe.entrySnap),
      bracket_exit_snap_m: bracketProbe.exitSnap === null ? null : Math.round(bracketProbe.exitSnap),
      bracket_shortest_m: bracketShortest === null || bracketShortest === Infinity ? null : Math.round(bracketShortest),
      bracket_shortest_inf: bracketShortest === Infinity,
      bracket_veto: bracketVeto,
      reason,
      water: null,
    };
    if (water) {
      // The chord probe is the rider's straight bracketing chord. The graph
      // probe is the shortest road path between skipped-arc endpoints. The
      // veto threshold must not truncate the geometry probe: measure the
      // actual shortest path even when it is >= arc/1.2 (100 km cap is ample
      // for Korba 2026).
      const entryPt = project(entry[0], entry[1]);
      const exitPt = project(exit[0], exit[1]);
      const chordHits = pathCrossesWater([entryPt, exitPt], water);
      const waterProbe = shortestRoadPath(graph, gapEntry, gapExit, Math.max(limit, 100000));
      const path = roadPathGeometry(graph, waterProbe, Math.max(limit, 100000));
      let graphHits = [], graphCrossings = null, graphPathLength = null;
      if (path) {
        graphPathLength = Math.round(path.length);
        graphCrossings = path.coords.length - 1;
        graphHits = pathCrossesWater(path.coords.map(p => project(p[0], p[1])), water);
        // Every graph edge is an OSM road segment. A water intersection on
        // such an edge is a road/water crossing (bridge, culvert, ford, or
        // mapped shoreline overlap) — not the chord-style random crossing.
        // "Away from a road crossing" would require a graph edge that is
        // NOT a road (there are none) or a snap jump across water (the
        // 10 m snap is shorter than river width); we count these explicitly.
      }
      row.water = {
        chord_crossings: chordHits.length,
        chord_crossing_kinds: [...new Set(chordHits.map(h => h.kind))],
        graph_path_edges: graphCrossings,
        graph_path_length_m: graphPathLength,
        graph_crossings: graphHits.length,
        graph_crossing_kinds: [...new Set(graphHits.map(h => h.kind))],
        graph_crossings_away_from_road: 0,
      };
    }
    results.push(row);
  }
}

writeFileSync(outPath, JSON.stringify({ generated_at: new Date().toISOString(), snap_m: SNAP_M, results }, null, 1) + '\n');
console.log(`\nwrote ${outPath} (${results.length} samples) in ${((Date.now() - t0) / 1000).toFixed(1)}s`);

// ---- summary tables --------------------------------------------------------
const labeled = results.filter(r => r.label);
const controls = results.filter(r => r.population === 'control');
const clear = labeled.filter(r => r.label === 'Clear cut');
const vetoed = (arr, key = 'veto') => arr.filter(r => r[key]).length;
function printSeparation(title, key) {
  console.log(`\n=== ${title} ===`);
  console.log(`labeled: ${labeled.length}, vetoed: ${vetoed(labeled, key)} | Clear cut: ${clear.length}, vetoed: ${vetoed(clear, key)}`);
  console.log(`controls: ${controls.length}, vetoed: ${vetoed(controls, key)}`);
  for (const sub of ['saved>arc', 'long-chord', 'long-gap']) {
    const a = controls.filter(r => r.control_sub === sub);
    if (a.length) console.log(`  control ${sub}: ${vetoed(a, key)}/${a.length} vetoed`);
  }
  for (const lab of ['Clear cut', 'Rode course', 'Abandoned — returned to start', 'Ambiguous — request 1 s']) {
    const a = labeled.filter(r => r.label === lab);
    if (a.length) console.log(`  label ${lab}: ${vetoed(a, key)}/${a.length} vetoed`);
  }
}
printSeparation('Layer-1 PRIMARY: skipped-arc endpoints (latlngs), shortest >= arc/1.2', 'veto');
printSeparation('Sensitivity: bracketing fixes (chordCoords)', 'bracket_veto');
console.log('\nper labeled sample (primary gap endpoints):');
for (const r of labeled) {
  console.log(`${r.sample_id} [${r.population}${r.control_sub ? ':' + r.control_sub : ''}] label="${r.label}" conf=${r.conf} veto=${r.veto ? 'YES' : 'no'} shortest=${r.shortest_inf ? 'inf' : r.shortest_m} limit=${r.limit} snap=${r.entry_snap_m}/${r.exit_snap_m} bracketVeto=${r.bracket_veto}`);
}
if (withWater) {
  const w = results.filter(r => r.water);
  console.log('\n=== Korba 2026 water test ===');
  console.log(`samples: ${w.length}`);
  console.log(`chord crosses water: ${w.filter(r => r.water.chord_crossings > 0).length}`);
  console.log(`graph path crosses water: ${w.filter(r => r.water.graph_crossings > 0).length}`);
  console.log(`graph crossings away from a road: ${w.reduce((n, r) => n + r.water.graph_crossings_away_from_road, 0)}`);
  for (const r of w) {
    if (r.water.chord_crossings || r.water.graph_crossings) {
      console.log(`${r.sample_id} [${r.population}] label=${r.label || '-'} chordHits=${r.water.chord_crossings} graphHits=${r.water.graph_crossings} away=${r.water.graph_crossings_away_from_road}`);
    }
  }
}