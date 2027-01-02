// Pure matching, geometry, and untimed-upload alignment core shared by
// verifier.html (browser, incl. file://) and Node scripts/checks.
// Classic UMD wrapper: attaches window.CTMatching in browsers and exports
// CommonJS in Node — no build step required.
(function (root) {
  "use strict";

  const R = 6371000;
  const rad = d => d * Math.PI / 180;

  function hav(lat1, lng1, lat2, lng2) {
    const dLat = rad(lat2 - lat1), dLng = rad(lng2 - lng1);
    const a = Math.sin(dLat / 2) ** 2 +
      Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(a));
  }

  function distPtSeg(plat, plng, a, b) { // meters, planar approx at local scale
    const midLat = rad((a[0] + b[0]) / 2);
    const dx = (b[1] - a[1]) * Math.cos(midLat), dy = b[0] - a[0];
    const px = (plng - a[1]) * Math.cos(midLat), py = plat - a[0];
    const L2 = dx * dx + dy * dy;
    const t = L2 ? Math.max(0, Math.min(1, (px * dx + py * dy) / L2)) : 0;
    return hav(plat, plng, a[0] + t * dy, a[1] + t * (b[1] - a[1]));
  }

  // drift bound: deviations up to this are pathing/GPS tolerance, not violations
  function driftMax(T) { return Math.max(50, 1.5 * T); }

  // rolling median, window 5 — removes GPS speckle from the deviation series
  function smoothDevs(devs) {
    const out = new Array(devs.length);
    for (let i = 0; i < devs.length; i++) {
      const a = devs.slice(Math.max(0, i - 2), Math.min(devs.length, i + 3)).slice().sort((x, y) => x - y);
      out[i] = a[a.length >> 1];
    }
    return out;
  }

  // Otsu threshold on the deviation histogram: splits on-course noise from real excursions
  function otsu(devs) {
    const BINS = 60, MAXD = 150, hist = new Array(BINS).fill(0);
    let n = 0;
    for (const d of devs) { hist[Math.min(BINS - 1, Math.floor(Math.min(d, MAXD) / MAXD * BINS))]++; n++; }
    const total = n, sumAll = hist.reduce((s, c, i) => s + c * (i + .5) * MAXD / BINS, 0);
    let wB = 0, sumB = 0, bestVar = -1, bestT = 20;
    for (let i = 0; i < BINS; i++) {
      wB += hist[i]; if (!wB) continue;
      const wF = total - wB; if (!wF) break;
      sumB += hist[i] * (i + .5) * MAXD / BINS;
      const mB = sumB / wB, mF = (sumAll - sumB) / wF;
      const v = wB * wF * (mB - mF) ** 2;
      if (v > bestVar) { bestVar = v; bestT = (i + 1) * MAXD / BINS; }
    }
    return Math.round(Math.min(60, Math.max(12, bestT)));
  }

  const COVER_TOL = 30;             // m — path distance to mark course covered
  const ROAD_TOL = 45;              // m — bypass path counts as "on road" within this
  const CAND_R = 150;               // m — HMM candidate radius (beyond this, rider is off the course corridor)
  const ROAD_CORRIDOR = 2000;       // m — downloaded OSM road corridor around course (matches download_roads.py)
  const CUT_MIN_ARC = 50;           // m — shorter uncovered runs are GPS noise
  const CUT_MIN_PATH = 15;          // m — bracketing fixes must differ (GPS resolution)
  const CUT_RATIO = 1.2;            // cut when course arc between fixes > ratio * ridden path
  const CUT_MAX_PATH_SPEED = 15;    // m/s — implied ridden speed ceiling (Layer-0 sanity)
  const CUT_MAX_PROGRESS_SPEED = 30;// m/s — implied course-progress ceiling (allows fast switchback cuts, catches loop-wrap teleports)
  const CUT_MAX_DT = 120;           // s — larger fix gaps are tracker dropouts (artifact), not probable cuts
  const CONF_ORDER = { confirmed: 0, probable: 1, uncertain: 2, artifact: 3 };

  // median seconds between consecutive fixes — 1 s for device recordings,
  // ~5–60 s for platform tracking modes
  function medianCadence(pts) {
    const dts = [];
    for (let i = 1; i < pts.length; i++) {
      const dt = pts[i][3] - pts[i - 1][3];
      if (dt > 0) dts.push(dt);
    }
    if (!dts.length) return Infinity;
    dts.sort((a, b) => a - b);
    return dts[dts.length >> 1];
  }

  // Reconstruct timestamps for an untimed export: both tracks cover the same
  // ride, so align them with a monotonic dynamic program (upload index walks
  // forward, platform index never goes backwards). Progress-mismatch penalty
  // is asymmetric (LH=20, LL=1) to keep loop courses on the right lap.
  // Inner minimization uses a two-pointer prefix-min + monotone deque: O(m·n).
  // Returns unix seconds aligned with pts, or null if >5% land >150 m away.
  function reconstructTimes(pts, platform) {
    const n = platform.length, m = pts.length;
    if (n < 2 || m < 2 || platform[0][3] == null || platform[n - 1][3] == null) return null;
    const dist = (u, p) => {
      const midLat = rad((u[0] + p[0]) / 2);
      const dx = (u[1] - p[1]) * Math.cos(midLat), dy = u[0] - p[0];
      return Math.sqrt(dx * dx + dy * dy) * 111320;
    };
    const D = new Float64Array(n);
    for (let k = 1; k < n; k++)
      D[k] = D[k - 1] + hav(platform[k - 1][0], platform[k - 1][1], platform[k][0], platform[k][1]);
    const LH = 20, LL = 1;
    if (n > 65535) return null;
    const from = new Uint16Array(m * n);
    let prev = new Float64Array(n), cur = new Float64Array(n);
    for (let j = 0; j < n; j++) prev[j] = dist(pts[0], platform[j]) + LH * D[j];
    for (let i = 1; i < m; i++) {
      const du = dist(pts[i - 1], pts[i]);
      let ja = -1, pmA = Infinity, argA = 0;
      const deque = [];
      let head = 0;
      for (let j = 0; j < n; j++) {
        const A = D[j] - du;
        while (ja + 1 <= j && D[ja + 1] <= A) {
          ja++;
          const v = prev[ja] - LH * D[ja];
          if (v < pmA) { pmA = v; argA = ja; }
        }
        const vb = prev[j] + LL * D[j];
        while (deque.length > head && prev[deque[deque.length - 1]] + LL * D[deque[deque.length - 1]] >= vb) deque.pop();
        deque.push(j);
        while (deque.length > head && deque[head] <= ja) head++;
        const costA = ja >= 0 ? pmA + LH * (D[j] - du) : Infinity;
        const costB = deque.length > head
          ? prev[deque[head]] + LL * D[deque[head]] + LL * (du - D[j]) : Infinity;
        if (costA <= costB) { cur[j] = dist(pts[i], platform[j]) + costA; from[i * n + j] = argA; }
        else { cur[j] = dist(pts[i], platform[j]) + costB; from[i * n + j] = deque[head]; }
      }
      const tmp = prev; prev = cur; cur = tmp;
    }
    const Dn = D[n - 1];
    let jEnd = 0;
    for (let j = 1; j < n; j++) if (prev[j] + LL * (Dn - D[j]) < prev[jEnd] + LL * (Dn - D[jEnd])) jEnd = j;
    const jmap = new Array(m);
    let j = jEnd;
    for (let i = m - 1; i >= 0; i--) {
      jmap[i] = j;
      if (i > 0) j = from[i * n + j];
    }
    let far = 0;
    for (let i = 0; i < m; i++) if (dist(pts[i], platform[jmap[i]]) > 150) far++;
    if (far > 0.05 * m) return null;
    const out = new Array(m);
    let prevT = -Infinity;
    for (let i = 0; i < m; i++) {
      const k = jmap[i];
      let t;
      if (k >= n - 1) t = platform[n - 1][3];
      else {
        const a = platform[k], b = platform[k + 1];
        const midLat = rad((a[0] + b[0]) / 2);
        const sx = (b[1] - a[1]) * Math.cos(midLat), sy = b[0] - a[0];
        const px = (pts[i][1] - a[1]) * Math.cos(midLat), py = pts[i][0] - a[0];
        const L2 = sx * sx + sy * sy;
        const f = L2 ? Math.max(0, Math.min(1, (px * sx + py * sy) / L2)) : 0;
        t = a[3] + f * (b[3] - a[3]);
      }
      if (t < prevT) t = prevT;
      prevT = t;
      out[i] = Math.round(t);
    }
    return out;
  }

  function courseCumulative(coursePoints) {
    const cum = [0];
    for (let i = 1; i < coursePoints.length; i++) {
      cum.push(cum[i - 1] + hav(coursePoints[i - 1][0], coursePoints[i - 1][1], coursePoints[i][0], coursePoints[i][1]));
    }
    return cum;
  }

  function buildSegGrid(course) {
    const CELL = 0.005, idx = new Map();
    for (let k = 0; k < course.length - 1; k++) {
      const a = course[k], b = course[k + 1];
      const x0 = Math.round(Math.min(a[0], b[0]) / CELL), x1 = Math.round(Math.max(a[0], b[0]) / CELL);
      const y0 = Math.round(Math.min(a[1], b[1]) / CELL), y1 = Math.round(Math.max(a[1], b[1]) / CELL);
      for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) {
        const key = x + ":" + y;
        (idx.get(key) || idx.set(key, []).get(key)).push(k);
      }
    }
    return { CELL, idx };
  }

  function distToCourse(lat, lng, course, segGrid) {
    if (!course || !segGrid) return Infinity;
    const { CELL, idx } = segGrid;
    const cx = Math.round(lat / CELL), cy = Math.round(lng / CELL);
    let best = Infinity;
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
      const l = idx.get((cx + dx) + ":" + (cy + dy));
      if (!l) continue;
      for (let i = 0; i < l.length; i++) {
        const k = l[i];
        const d = distPtSeg(lat, lng, course[k], course[k + 1]);
        if (d < best) best = d;
      }
    }
    return best;
  }

  // Exact boolean check for distToCourse(lat, lng, course, segGrid) <= tol:
  // queries only segGrid cells reachable within tol and bbox-prunes before distPtSeg.
  function nearCourse(lat, lng, course, segGrid, tol) {
    const { CELL, idx } = segGrid;
    const dLat = (tol + 2) / 110500;
    const cosLat = Math.max(0.01, Math.cos(rad(Math.min(89.9, Math.abs(lat) + dLat))));
    const dLng = (tol + 2) / (110500 * cosLat);
    const x0 = Math.round((lat - dLat) / CELL), x1 = Math.round((lat + dLat) / CELL);
    const y0 = Math.round((lng - dLng) / CELL), y1 = Math.round((lng + dLng) / CELL);
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) {
      const l = idx.get(x + ":" + y);
      if (!l) continue;
      for (let i = 0; i < l.length; i++) {
        const k = l[i];
        const a = course[k], b = course[k + 1];
        if (lat < (a[0] < b[0] ? a[0] : b[0]) - dLat || lat > (a[0] > b[0] ? a[0] : b[0]) + dLat) continue;
        if (lng < (a[1] < b[1] ? a[1] : b[1]) - dLng || lng > (a[1] > b[1] ? a[1] : b[1]) + dLng) continue;
        if (distPtSeg(lat, lng, a, b) <= tol) return true;
      }
    }
    return false;
  }

  function buildRoadGrid(roads, course, segGrid) {
    if (!roads || !roads.length) return null;
    const CELL = 0.005, idx = new Map(), segs = [];
    const filterCourse = !!(course && segGrid);
    roads.forEach(w => {
      const pts = w.pts;
      let aOn;
      for (let k = 0; k < pts.length - 1; k++) {
        const a = pts[k], b = pts[k + 1];
        if (filterCourse) {
          if (aOn === undefined) aOn = nearCourse(a[0], a[1], course, segGrid, COVER_TOL);
          let bOn;
          if (aOn) {
            bOn = nearCourse(b[0], b[1], course, segGrid, COVER_TOL);
            if (bOn && nearCourse((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, course, segGrid, COVER_TOL)) {
              aOn = bOn;
              continue;
            }
          }
          aOn = bOn;
        }
        const si = segs.length;
        segs.push([a, b]);
        const x0 = Math.round(Math.min(a[0], b[0]) / CELL), x1 = Math.round(Math.max(a[0], b[0]) / CELL);
        const y0 = Math.round(Math.min(a[1], b[1]) / CELL), y1 = Math.round(Math.max(a[1], b[1]) / CELL);
        for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) {
          const key = x + ":" + y;
          (idx.get(key) || idx.set(key, []).get(key)).push(si);
        }
      }
    });
    return { CELL, idx, segs };
  }

  function distToRoad(lat, lng, roadGrid) {
    if (!roadGrid) return Infinity;
    const { CELL, idx, segs } = roadGrid;
    const cx = Math.round(lat / CELL), cy = Math.round(lng / CELL);
    let best = Infinity;
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
      const l = idx.get((cx + dx) + ":" + (cy + dy));
      if (!l) continue;
      for (const si of l) {
        const [a, b] = segs[si];
        const d = distPtSeg(lat, lng, a, b);
        if (d < best) best = d;
      }
    }
    return best;
  }

  function projOnSeg(p, k, course, cum) {
    const a = course[k], b = course[k + 1];
    const cs = cum[k], L = cum[k + 1] - cum[k];
    if (L === 0) return null;
    const cosL = Math.cos(rad((a[0] + b[0]) / 2));
    const dx = (b[1] - a[1]) * cosL, dy = b[0] - a[0];
    const px = (p[1] - a[1]) * cosL, py = p[0] - a[0];
    const L2 = dx * dx + dy * dy;
    const t = L2 ? (px * dx + py * dy) / L2 : 0;
    if (t < 0 || t > 1) return null;
    return { dist: hav(p[0], p[1], a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])), s: cs + t * L, k };
  }

  function segAt(s, cum) {
    let lo = 0, hi = cum.length - 2;
    while (lo < hi) { const m = (lo + hi + 1) >> 1; if (cum[m] <= s) lo = m; else hi = m - 1; }
    return lo;
  }

  // HMM map matching (Newson & Krumm style Viterbi) constrained to the course
  // polyline. Returns {s, d, cover}.
  function projectTrack(pts, course, cum, grid) {
    const M = course.length;
    if (!pts.length) return { s: [], d: [], cover: new Uint8Array(M - 1) };
    const VMAX = 12;
    const emit = d => (d / 10) ** 2;

    let prevStates = null, prevPt = null, prevBest = null;
    const back = [], chosen = [];
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      let list = [];
      const cx = Math.round(p[0] / grid.CELL), cy = Math.round(p[1] / grid.CELL);
      const segs = new Set();
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
        const l = grid.idx.get((cx + dx) + ":" + (cy + dy));
        if (l) for (const k of l) segs.add(k);
      }
      for (const k of segs) {
        const r = projOnSeg(p, k, course, cum);
        if (r && r.dist <= CAND_R) list.push(r);
      }
      if (i === 0) list.push({ s: 0, dist: hav(p[0], p[1], course[0][0], course[0][1]), k: 0 });
      if (!list.length) {
        const k = segAt(prevBest.s, cum), a = course[k], b = course[k + 1];
        const L = cum[k + 1] - cum[k] || 1e-9;
        const t = Math.min(1, Math.max(0, (prevBest.s - cum[k]) / L));
        list = [{ s: prevBest.s, k, dist: hav(p[0], p[1],
          a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])) }];
      }
      const states = list.map(c => ({ s: c.s, d: c.dist, k: c.k, cost: emit(c.dist), par: -1 }));
      if (prevStates) {
        const dt = Math.max(1, p[3] - prevPt[3]);
        for (const st of states) {
          let bestC = Infinity, bi = -1;
          for (let a = 0; a < prevStates.length; a++) {
            const ps = prevStates[a];
            const dS = st.s - ps.s;
            let trans = (Math.max(0, dS - VMAX * dt) / 50) ** 2;
            if (dS < -30) trans += ((-dS - 30) / 10) ** 2;
            const c = ps.cost + trans;
            if (c < bestC) { bestC = c; bi = a; }
          }
          st.cost += bestC; st.par = bi;
        }
      }
      back.push(states.map(x => x.par));
      prevBest = states.reduce((b, x) => x.cost < b.cost ? x : b, states[0]);
      prevStates = states; prevPt = p;
      chosen.push(states);
    }
    const n = pts.length;
    const s = new Array(n), d = new Array(n);
    let bi = 0;
    for (let a = 1; a < prevStates.length; a++) if (prevStates[a].cost < prevStates[bi].cost) bi = a;
    for (let i = n - 1; i >= 0; i--) {
      const st = chosen[i][bi];
      s[i] = st.s; d[i] = st.d;
      bi = back[i][bi];
    }
    const cover = new Uint8Array(M - 1);
    const markNear = (lat, lng) => {
      const cx = Math.round(lat / grid.CELL), cy = Math.round(lng / grid.CELL);
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
        const l = grid.idx.get((cx + dx) + ":" + (cy + dy));
        if (!l) continue;
        for (const k of l) {
          if (cover[k]) continue;
          const r = projOnSeg([lat, lng], k, course, cum);
          if (r && r.dist <= COVER_TOL) cover[k] = 1;
        }
      }
    };
    for (let i = 0; i < n; i++) {
      const p = pts[i];
      if (i === 0) { markNear(p[0], p[1]); continue; }
      const q = pts[i - 1];
      const steps = Math.max(1, Math.ceil(hav(q[0], q[1], p[0], p[1]) / 30));
      for (let t = 0; t <= steps; t++) {
        const f = t / steps;
        markNear(q[0] + f * (p[0] - q[0]), q[1] + f * (p[1] - q[1]));
      }
    }
    return { s, d, cover };
  }

  // Find the first fix where a rider wraps back into the start quarter after
  // genuinely riding on the course ([25%, finishZone)) and reaching the finish
  // zone. Returns that fix index (or s.length if no post-finish wrap occurs).
  // Pre-start standing at a shared start/finish venue toggles between ~0 and
  // ~courseLen without entering [25%, finishZone), so it never trips this guard,
  // while late-starting trackers turning on anywhere before finishZone
  // (including the final quarter >75%) are still protected.
  function postFinishCutoff(s, courseLen) {
    if (!courseLen || courseLen <= 0) return s.length;
    const startZone = courseLen * 0.25;
    const finishZone = courseLen - Math.min(1000, courseLen * 0.05);
    let seenCourse = false, seenFinish = false;
    for (let i = 0; i < s.length; i++) {
      const si = s[i];
      if (!seenCourse) {
        if (si >= startZone && si < finishZone) seenCourse = true;
      } else if (!seenFinish) {
        if (si >= finishZone) seenFinish = true;
      } else if (si < startZone) {
        return i;
      }
    }
    return s.length;
  }

  // Find bracketing fixes (i0, i1) around an uncovered course gap [cum[j], cum[j2]]
  // in time order without latching onto pre-start finish-area fixes, post-finish
  // loop wraps (bounded by optional `end`), or late loop/abandon returns: pick
  // the earliest i1 >= cum[j2] after any prior fix <= cum[j] + 5, then walk i0
  // backward from i1 - 1 to the nearest <= cum[j] + 5. When deviation series `d`
  // is supplied, also walk i0 backward and i1 forward across off-course fixes
  // (d > COVER_TOL — both > CAND_R frozen-s plateaus and 31–150 m nudged-s fixes)
  // while strictly preserving the bracket bounds (s[i0 - 1] <= lo + 5,
  // s[i1 + 1] >= hi, and i1 < limit), so i0/i1 land on the true departure and
  // rejoin fixes without ever wrapping across pre-start/post-finish/loop jumps.
  function bracketFixes(s, lo, hi, d, end) {
    const limit = end == null ? s.length : Math.min(end, s.length);
    let seenBefore = false, i1 = -1;
    for (let i = 0; i < limit; i++) {
      if (seenBefore && s[i] >= hi) { i1 = i; break; }
      if (s[i] <= lo + 5) seenBefore = true;
    }
    if (i1 < 1) return null;
    for (let i = i1 - 1; i >= 0; i--) {
      if (s[i] <= lo + 5) {
        let i0 = i;
        if (d) {
          while (i0 > 0 && d[i0] > COVER_TOL && s[i0 - 1] <= lo + 5) i0--;
          while (i1 < limit - 1 && d[i1] > COVER_TOL && s[i1 + 1] >= hi) i1++;
        }
        return [i0, i1];
      }
    }
    return null;
  }

  function detectCuts(pts, proj, course, cum, roadGrid) {
    const M = course.length, s = proj.s;
    const raceEnd = postFinishCutoff(s, cum[M - 1]);
    const cuts = [];
    let coveredArc = 0;
    let j = 0;
    while (j < M - 1) {
      if (proj.cover[j]) { coveredArc += cum[j + 1] - cum[j]; j++; continue; }
      let j2 = j;
      while (j2 < M - 1 && !proj.cover[j2]) j2++;
      const arc = cum[j2] - cum[j];
      if (arc >= CUT_MIN_ARC) {
        const br = bracketFixes(s, cum[j], cum[j2], proj.d, raceEnd);
        if (br) {
          const [i0, i1] = br;
          const arcJump = s[i1] - s[i0];
          let pathLen = 0;
          for (let i = i0; i < i1; i++) pathLen += hav(pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1]);
          const chord = hav(pts[i0][0], pts[i0][1], pts[i1][0], pts[i1][1]);
          const durGap = pts[i1][3] - pts[i0][3];
          const pathSpeed = durGap > 0 ? pathLen / durGap : Infinity;
          const progressSpeed = durGap > 0 ? arcJump / durGap : Infinity;
          const saved = arcJump - pathLen;
          let maxDev = 0;
          if (proj.d) {
            for (let i = i0; i <= i1; i++) if (proj.d[i] > maxDev) maxDev = proj.d[i];
          }
          // Layer-0 bug-class invariants:
          // - saved <= arc (arcJump - pathLen <= arc): you cannot save more than
          //   the skipped arc itself. Catches HMM loop-wraps and bracket overshoot
          //   where arcJump far exceeds arc + pathLen.
          // - pathSpeed <= 15 m/s on 2-fix gaps only (i1 - i0 <= 1): rejects 2-fix
          //   tracker timestamp-burst glitches where zero intermediate fixes prove
          //   travel, without dropping real multi-fix fast descents or car rides.
          // - progressSpeed <= 30 m/s: catches teleports across loops even when
          //   pathLen is tiny, while allowing fast descents + switchback shortcuts.
          const twoFix = (i1 - i0) <= 1;
          const plausible = saved <= arc &&
            (!twoFix || pathSpeed <= CUT_MAX_PATH_SPEED) &&
            progressSpeed <= CUT_MAX_PROGRESS_SPEED;
          // Stackable detection reasons:
          // - isShortcut: classic shortcut (course arc jump > CUT_RATIO * ridden path).
          // - isBypass: sustained multi-fix detour/bypass genuinely outside the
          //   150 m course corridor (CAND_R), even when ratio <= 1.2 or saved <= 0.
          const isShortcut = arcJump > CUT_RATIO * pathLen;
          const isBypass = (i1 - i0 >= 2) && maxDev > CAND_R;
          if (plausible && pathLen >= CUT_MIN_PATH && (isShortcut || isBypass)) {
            let depth = 0;
            const arcPts = course.slice(j, j2 + 1);
            for (let a = 0; a < arcPts.length; a += 3) {
              const c = arcPts[a];
              let minD = Infinity;
              for (let i = i0; i < i1; i++) {
                const dd = distPtSeg(c[0], c[1], pts[i], pts[i + 1]);
                if (dd < minD) minD = dd;
              }
              if (minD > depth) depth = minD;
            }
            let maxDt = 0;
            for (let i = i0; i < i1; i++) maxDt = Math.max(maxDt, pts[i + 1][3] - pts[i][3]);
            let onRoad = 0, nSamples = 0;
            const midLo = 0.2 * pathLen, midHi = 0.8 * pathLen;
            let acc = 0;
            for (let i = i0; i < i1; i++) {
              const a = pts[i], b = pts[i + 1];
              const segLen = hav(a[0], a[1], b[0], b[1]);
              const s0 = acc, s1 = acc + segLen; acc = s1;
              const lo = Math.max(s0, midLo), hi = Math.min(s1, midHi);
              if (hi <= lo) continue;
              const steps = Math.max(1, Math.ceil((hi - lo) / 15));
              for (let t = 0; t < steps; t++) {
                const f0 = (lo + (t + 0.5) * (hi - lo) / steps - s0) / (segLen || 1);
                nSamples++;
                if (distToRoad(a[0] + f0 * (b[0] - a[0]), a[1] + f0 * (b[1] - a[1]), roadGrid) <= ROAD_TOL) onRoad++;
              }
            }
            const roadFrac = nSamples ? onRoad / nSamples : 0;
            // Tracker dropouts (maxDt > CUT_MAX_DT) are downgraded to artifact
            // rather than flagged probable/uncertain. Multi-fix excursions beyond
            // ROAD_CORRIDOR (2 km) leave the downloaded OSM road map, so they
            // classify directly by cadence instead of failing roadFrac. Within
            // the road corridor, a 2-fix gap (zero intermediate off-course fixes)
            // never placed the rider off course, so cap it at uncertain.
            const beyondCorridor = (i1 - i0 >= 2) && maxDev > ROAD_CORRIDOR;
            const conf = chord < 30 || maxDt > CUT_MAX_DT ? "artifact"
                       : beyondCorridor ? (maxDt <= 10 ? "confirmed" : "probable")
                       : roadFrac >= 0.8 ? (twoFix ? "uncertain" : (maxDt <= 10 ? "confirmed" : "probable"))
                       : roadFrac < 0.4 ? "artifact" : "uncertain";
            cuts.push({
              j0: j, j2, km: cum[j], arc, chord,
              saved: Math.round(saved), path: Math.round(pathLen),
              depth: Math.round(depth),
              conf, kind: isShortcut ? "shortcut" : "bypass", beyondCorridor,
              roadFrac: Math.round(roadFrac * 100), maxDt,
              dur: durGap, t0: pts[i0][3],
              latlngs: course.slice(j, j2 + 1).map(p => [p[0], p[1]]),
              chordCoords: [[pts[i0][0], pts[i0][1]], [pts[i1][0], pts[i1][1]]],
              pathCoords: pts.slice(i0, i1 + 1).map(p => [p[0], p[1]]),
            });
          }
        }
      }
      j = j2;
    }
    return { cuts: cuts.sort((a, b) => CONF_ORDER[a.conf] - CONF_ORDER[b.conf] || b.depth - a.depth), coveredArc };
  }

  function analyze(pts, entry, T, cum) {
    const devs = entry.sm, OFF = T, DM = driftMax(T);
    let ridden = 0, offDist = 0, offTime = 0, driftDist = 0, maxDev = 0, maxDevI = 0;
    const segLen = new Array(pts.length - 1);
    for (let i = 0; i < pts.length - 1; i++) {
      const [a, b] = [pts[i], pts[i + 1]];
      segLen[i] = hav(a[0], a[1], b[0], b[1]);
      ridden += segLen[i];
      const dev = Math.max(devs[i], devs[i + 1]);
      if (dev >= DM) {
        offDist += segLen[i];
        if (segLen[i] / Math.max(1, b[3] - a[3]) > 0.5) offTime += (b[3] - a[3]);
      } else if (dev >= OFF) {
        driftDist += segLen[i];
      }
      if (devs[i] > maxDev) { maxDev = devs[i]; maxDevI = i; }
    }
    const last = devs.length - 1;
    if (devs[last] > maxDev) { maxDev = devs[last]; maxDevI = last; }
    const excursions = [];
    let start = null;
    for (let i = 0; i < pts.length; i++) {
      const off = devs[i] >= DM;
      if (off && start === null) start = i;
      if (!off && start !== null) { excursions.push([start, i]); start = null; }
    }
    if (start !== null) excursions.push([start, pts.length - 1]);
    const exc = excursions.map(([a, b]) => {
      let dist = 0, maxDev = 0;
      for (let i = a; i < b; i++) dist += segLen[i];
      for (let i = a; i <= b; i++) if (devs[i] > maxDev) maxDev = devs[i];
      return { dist, dur: pts[b][3] - pts[a][3], t0: pts[a][3],
               maxDev, km: entry.s[a], idx: a };
    }).sort((x, y) => y.dist - x.dist);
    return { ridden, offDist, offTime, driftDist, maxDev, maxDevAt: pts[maxDevI][3], excursions: exc, courseLen: cum[cum.length - 1] };
  }

  const api = {
    R, rad, hav, distPtSeg, driftMax, smoothDevs, otsu,
    COVER_TOL, ROAD_TOL, CAND_R, ROAD_CORRIDOR, CUT_MIN_ARC, CUT_MIN_PATH, CUT_RATIO,
    CUT_MAX_PATH_SPEED, CUT_MAX_PROGRESS_SPEED, CUT_MAX_DT, CONF_ORDER,
    medianCadence, reconstructTimes,
    courseCumulative, buildSegGrid, distToCourse, buildRoadGrid, distToRoad,
    projOnSeg, segAt, projectTrack, postFinishCutoff, bracketFixes, detectCuts, analyze,
  };

  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) root.CTMatching = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
