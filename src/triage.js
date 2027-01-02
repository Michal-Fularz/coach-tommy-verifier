// Pure whole-event triage, course/reroute clustering, and chunked scan runner
// shared by verifier.html (browser, incl. file://) and Node checks.
// Classic UMD wrapper: attaches window.CTTriage in browsers and exports
// CommonJS in Node — no build step required.
(function (root) {
  "use strict";

  const CLUSTER_BUCKET_M = 250;        // m — midpoint spatial bucket width
  const CLUSTER_ARC_MAX_RATIO = 3;     // symmetric scale ratio for arc compatibility
  const CLUSTER_ARC_MIN_SLACK_M = 500; // m — minimum scale slack for small arcs
  const FAST_SPEED_KMH = 54;           // km/h — matches Math.round(CUT_MAX_PATH_SPEED * 3.6)
  const TIER_ORDER = { confirmed: 0, probable: 1, uncertain: 2, artifact: 3 };
  const PRIMARY_TIERS = { confirmed: true, probable: true };

  function isRealRider(rider) {
    return !!rider && String(rider.bib) !== "0";
  }

  function cutMidpoint(cut) {
    return cut.km + cut.arc / 2;
  }

  function clusterBucket(cut) {
    return Math.round(cutMidpoint(cut) / CLUSTER_BUCKET_M);
  }

  function clusterIdForBucket(bucket) {
    return "b:" + bucket;
  }

  function lowerMedian(nums) {
    if (!nums || !nums.length) return null;
    const sorted = nums.slice().sort((a, b) => a - b);
    return sorted[(sorted.length - 1) >> 1];
  }

  function median(nums) {
    if (!nums || !nums.length) return null;
    const sorted = nums.slice().sort((a, b) => a - b);
    const m = sorted.length >> 1;
    return sorted.length % 2 ? sorted[m] : (sorted[m - 1] + sorted[m]) / 2;
  }

  function arcCompatible(arc, anchor) {
    return arc <= Math.max(anchor * CLUSTER_ARC_MAX_RATIO, anchor + CLUSTER_ARC_MIN_SLACK_M) &&
      anchor <= Math.max(arc * CLUSTER_ARC_MAX_RATIO, arc + CLUSTER_ARC_MIN_SLACK_M);
  }

  function cutSpeedKmh(cut) {
    if (!cut || cut.conf === "artifact" || !(cut.dur > 0) || !(cut.path > 0)) return null;
    return Math.round((cut.path / cut.dur) * 3.6);
  }

  function isFastCut(cut) {
    const kmh = cutSpeedKmh(cut);
    return kmh != null && kmh > FAST_SPEED_KMH;
  }

  function compareBib(a, b) {
    return String(a || "").localeCompare(String(b || ""), undefined, { numeric: true });
  }

  function toMutedSet(mutedIds) {
    if (!mutedIds) return new Set();
    return mutedIds instanceof Set ? mutedIds : new Set(mutedIds);
  }

  function resolveBuckets(entries, opts) {
    const totalRiders = opts && opts.totalRiders != null ? opts.totalRiders : entries.length;
    const includeUncertain = !!(opts && opts.includeUncertain);
    const minRiders = (opts && opts.minRiders != null)
      ? opts.minRiders
      : (totalRiders >= 5 ? 3 : 2);
    const mutedIds = toMutedSet(opts && opts.mutedIds);

    const byBucket = new Map();
    for (const entry of entries) {
      const cuts = entry.cuts || [];
      for (const cut of cuts) {
        if (!cut || cut.conf === "artifact") continue;
        if (cut.conf !== "confirmed" && cut.conf !== "probable" && cut.conf !== "uncertain") continue;
        const b = clusterBucket(cut);
        let list = byBucket.get(b);
        if (!list) { list = []; byBucket.set(b, list); }
        list.push({ rider: entry.rider, cut });
      }
    }

    const clusters = [];
    const mutedCutSet = new Set();

    for (const [bucket, items] of byBucket.entries()) {
      const id = clusterIdForBucket(bucket);
      const primItems = items.filter(x => PRIMARY_TIERS[x.cut.conf]);
      let bucketAnchor;
      if (primItems.length) {
        const anchorPrim = lowerMedian(primItems.map(x => x.cut.arc));
        const primInliers = primItems.filter(x => arcCompatible(x.cut.arc, anchorPrim));
        const primRiderCount = new Set(primInliers.map(x => String(x.rider.bib))).size;
        bucketAnchor = primRiderCount >= minRiders
          ? anchorPrim
          : lowerMedian(items.map(x => x.cut.arc));
      } else {
        bucketAnchor = lowerMedian(items.map(x => x.cut.arc));
      }

      const allInliers = items.filter(x => arcCompatible(x.cut.arc, bucketAnchor));
      if (!allInliers.length) continue;

      const isMuted = mutedIds.has(id);
      if (isMuted) {
        for (const x of allInliers) mutedCutSet.add(x.cut);
      }

      const scopedInliers = includeUncertain
        ? allInliers
        : allInliers.filter(x => PRIMARY_TIERS[x.cut.conf]);
      const scopedRiderCount = new Set(scopedInliers.map(x => String(x.rider.bib))).size;

      if (scopedRiderCount < minRiders && !isMuted) continue;

      const displayItems = scopedRiderCount >= minRiders ? scopedInliers : allInliers;
      const riderSet = new Set();
      const tierSets = { confirmed: new Set(), probable: new Set(), uncertain: new Set() };
      for (const x of displayItems) {
        const bib = String(x.rider.bib);
        riderSet.add(bib);
        if (tierSets[x.cut.conf]) tierSets[x.cut.conf].add(bib);
      }

      const medArc = Math.round(median(displayItems.map(x => x.cut.arc)));
      const medSaved = Math.round(median(displayItems.map(x => x.cut.saved)));
      const midKm = Math.round(median(displayItems.map(x => cutMidpoint(x.cut))));

      let rep = displayItems[0];
      let bestDiff = Math.abs(rep.cut.arc - medArc);
      for (let i = 1; i < displayItems.length; i++) {
        const cur = displayItems[i];
        const diff = Math.abs(cur.cut.arc - medArc);
        if (diff < bestDiff ||
            (diff === bestDiff && (
              (TIER_ORDER[cur.cut.conf] - TIER_ORDER[rep.cut.conf]) < 0 ||
              (TIER_ORDER[cur.cut.conf] === TIER_ORDER[rep.cut.conf] &&
                compareBib(cur.rider.bib, rep.rider.bib) < 0)
            ))) {
          rep = cur;
          bestDiff = diff;
        }
      }

      clusters.push({
        id,
        bucket,
        centerKm: bucket * CLUSTER_BUCKET_M,
        midKm,
        riders: riderSet.size,
        totalRiders,
        pct: totalRiders > 0 ? Math.round((100 * riderSet.size) / totalRiders) : 0,
        cutsCount: displayItems.length,
        tierCounts: {
          confirmed: tierSets.confirmed.size,
          probable: tierSets.probable.size,
          uncertain: tierSets.uncertain.size,
        },
        medArc,
        medSaved,
        isDetour: medSaved < 0,
        muted: isMuted,
        repCut: rep.cut,
        cutSet: new Set(displayItems.map(x => x.cut)),
      });
    }

    clusters.sort((a, b) =>
      b.riders - a.riders ||
      b.cutsCount - a.cutsCount ||
      a.midKm - b.midKm
    );

    return { clusters, mutedCutSet };
  }

  function buildCourseClusters(riderEntries, opts) {
    const entries = (riderEntries || []).filter(e => e && isRealRider(e.rider));
    return resolveBuckets(entries, opts).clusters;
  }

  function analyzeEventTriage(riderEntries, opts) {
    const entries = (riderEntries || []).filter(e => e && isRealRider(e.rider));
    const totalRiders = entries.length;
    const includeUncertain = !!(opts && opts.includeUncertain);
    const showMuted = !!(opts && opts.showMuted);
    const mutedIds = toMutedSet(opts && opts.mutedIds);

    const { clusters, mutedCutSet } = resolveBuckets(entries, {
      totalRiders,
      includeUncertain,
      minRiders: opts && opts.minRiders,
      mutedIds,
    });

    const tiers = {
      confirmed: { riders: 0, cuts: 0, ratePer100: 0 },
      probable: { riders: 0, cuts: 0, ratePer100: 0 },
      uncertain: { riders: 0, cuts: 0, ratePer100: 0 },
    };
    let flaggedPrimaryRiders = 0;
    let mutedCutsCount = 0;
    let mutedRidersCount = 0;

    const riders = [];

    for (const entry of entries) {
      const cuts = entry.cuts || [];
      const hasTier = { confirmed: false, probable: false, uncertain: false };
      let hadMuted = false;
      const matched = [];

      for (const cut of cuts) {
        if (!cut || cut.conf === "artifact") continue;
        const isMutedCut = mutedCutSet.has(cut);
        if (isMutedCut) {
          mutedCutsCount++;
          hadMuted = true;
        } else if (tiers[cut.conf]) {
          tiers[cut.conf].cuts++;
          hasTier[cut.conf] = true;
        }
        const eligibleTier = PRIMARY_TIERS[cut.conf] || (includeUncertain && cut.conf === "uncertain");
        if (eligibleTier && (showMuted || !isMutedCut)) {
          matched.push(cut);
        }
      }

      if (hadMuted) mutedRidersCount++;
      if (hasTier.confirmed) tiers.confirmed.riders++;
      if (hasTier.probable) tiers.probable.riders++;
      if (hasTier.uncertain) tiers.uncertain.riders++;
      if (hasTier.confirmed || hasTier.probable) flaggedPrimaryRiders++;

      if (!matched.length) continue;

      matched.sort((a, b) =>
        (TIER_ORDER[a.conf] - TIER_ORDER[b.conf]) ||
        (b.arc - a.arc) ||
        (b.saved - a.saved) ||
        (a.km - b.km)
      );

      let maxArc = -Infinity;
      let maxSaved = -Infinity;
      let hasFast = false;
      let fastMaxKmh = 0;
      let allMuted = true;
      const tierCounts = { confirmed: 0, probable: 0, uncertain: 0 };

      for (const c of matched) {
        if (c.arc > maxArc) maxArc = c.arc;
        if (c.saved > maxSaved) maxSaved = c.saved;
        if (tierCounts[c.conf] != null) tierCounts[c.conf]++;
        const kmh = cutSpeedKmh(c);
        if (kmh != null && kmh > FAST_SPEED_KMH) {
          hasFast = true;
          if (kmh > fastMaxKmh) fastMaxKmh = kmh;
        }
        if (!mutedCutSet.has(c)) allMuted = false;
      }

      riders.push({
        rider: entry.rider,
        bestTier: matched[0].conf,
        cuts: matched,
        topCut: matched[0],
        maxArc,
        maxSaved,
        tierCounts,
        hasFast,
        fastMaxKmh,
        allMuted,
      });
    }

    const per100 = n => totalRiders > 0 ? Number(((100 * n) / totalRiders).toFixed(1)) : 0;
    tiers.confirmed.ratePer100 = per100(tiers.confirmed.riders);
    tiers.probable.ratePer100 = per100(tiers.probable.riders);
    tiers.uncertain.ratePer100 = per100(tiers.uncertain.riders);

    riders.sort((a, b) =>
      (TIER_ORDER[a.bestTier] - TIER_ORDER[b.bestTier]) ||
      (b.maxArc - a.maxArc) ||
      (b.maxSaved - a.maxSaved) ||
      (b.cuts.length - a.cuts.length) ||
      compareBib(a.rider.bib, b.rider.bib)
    );

    return {
      totalRiders,
      summary: {
        totalRiders,
        flaggedPrimaryRiders,
        mutedCutsCount,
        mutedRidersCount,
        tiers,
      },
      clusters,
      mutedClusterIds: [...mutedIds],
      mutedCutsCount,
      riders,
    };
  }

  function runChunkedScan(items, processItem, opts) {
    const chunkSize = Math.max(1, (opts && opts.chunkSize) || 8);
    const maxChunkMs = (opts && opts.maxChunkMs != null) ? opts.maxChunkMs : null;
    const schedule = (opts && opts.schedule) || (fn => setTimeout(fn, 0));
    const isCancelled = (opts && opts.isCancelled) || (() => false);
    const onProgress = (opts && opts.onProgress) || (() => {});
    const now = (opts && opts.now) || (() => Date.now());

    return new Promise((resolve, reject) => {
      const list = items || [];
      const total = list.length;
      let idx = 0;

      if (total === 0) {
        if (isCancelled()) {
          resolve({ cancelled: true, completed: 0, total: 0 });
          return;
        }
        onProgress(0, 0);
        resolve({ cancelled: false, completed: 0, total: 0 });
        return;
      }

      function step() {
        if (isCancelled()) {
          resolve({ cancelled: true, completed: idx, total });
          return;
        }
        const sliceStart = now();
        let sliceCount = 0;
        try {
          while (idx < total) {
            if (isCancelled()) {
              resolve({ cancelled: true, completed: idx, total });
              return;
            }
            processItem(list[idx], idx);
            idx++;
            sliceCount++;
            if (sliceCount >= chunkSize || (maxChunkMs != null && now() - sliceStart >= maxChunkMs)) {
              break;
            }
          }
          onProgress(idx, total);
          if (idx >= total) {
            resolve({ cancelled: false, completed: idx, total });
          } else {
            schedule(step);
          }
        } catch (err) {
          reject(err);
        }
      }

      schedule(step);
    });
  }

  const api = {
    CLUSTER_BUCKET_M,
    CLUSTER_ARC_MAX_RATIO,
    CLUSTER_ARC_MIN_SLACK_M,
    FAST_SPEED_KMH,
    TIER_ORDER,
    isRealRider,
    cutMidpoint,
    clusterBucket,
    clusterIdForBucket,
    lowerMedian,
    median,
    arcCompatible,
    cutSpeedKmh,
    isFastCut,
    buildCourseClusters,
    analyzeEventTriage,
    runChunkedScan,
  };

  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) root.CTTriage = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
