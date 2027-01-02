# Event Triage & Course-Audit View — Implementation Plan

**Date:** 2027-01-02  
**Branch:** `feat/event-triage-and-course-audit`  
**Status:** Approved (Stage 2 Gemini Carbon High)

---

## 1. Goal & Alignment with Product Vision

Build an in-browser **Event Triage & Course-Audit View** in `verifier.html` backed by pure, unit-tested logic in `src/triage.js`.

Per [`docs/product-vision.md`](../../product-vision.md), this view serves **Stage 1 (Screening / Triage)** for organizers reviewing multi-hundred-rider events:
- Answers **"Which course sections confused many riders or had a race-day reroute?"** strictly separately from individual rider flags, with explicit `% of field` denominators and one-click reroute acknowledgement/muting.
- Answers **"Which individual riders should we inspect or ask for a 1 s GPX?"** using honest triage wording (never claiming sparse platform flags are proof of cheating).
- Preserves **zero-backend, zero-build-step** execution on both GitHub Pages and `file://`.
- Leaves [`src/matching.js`](../../../src/matching.js) **100% untouched** so `detector_hash` (`9bd8ae7d7b5b1f27`), [`data/rating/queue.json`](../../../data/rating/queue.json), and all 61 pinned regression ratings stay bit-for-bit stable.

---

## 2. Empirical Grounding (Why Midpoint Clustering, Symmetric Scale Guard & Tier Scope Matter)

Probing the bundled race data with the live `src/matching.js` detector revealed three critical facts that shape the design:

1. **Start-`km` bucketing splits real reroutes; 250 m midpoint bucketing keeps them unified.**
   - On `poznanska_korba_2026` (330 real riders), the race-day reroute around km 11.5 produces **302 `probable` bypasses** (`saved ≈ -2,885 m`, i.e. `+2,885 m longer`): 264 start in `km 11.15–11.28` and 38 start at `km 11.36`, all rejoining at `km 11.78–11.87`.
   - `Math.round(c.km / 200)` (from `scripts/prototype_hotspots.mjs`) splits this single reroute into two buckets (`264` + `38`).
   - Bucketing by skipped-arc midpoint `Math.round((c.km + c.arc / 2) / 250)` unifies **all 302 / 330 riders (92%)** into one single cluster (`b:46`, `centerKm = 11,500 m` → `km 11.5`, median arc `585 m`, median `+2,885 m longer`).
   - Across `poznanska_korba_2025` (299 riders), `zimowy_szwung_2026_50` (12 riders), `pyra_trail_2026_150km` (51 riders), `pyra_trail_2026_300km` (28 riders), and `brevet_niepodleglosci_2026_108` (63 riders), 250 m midpoint buckets cleanly separate distinct bends without transitive interval-chaining bugs.

2. **Bimodal / multi-scale midpoint collisions occur in real data and require lower-median + symmetric arc compatibility.**
   - On `poznanska_korba_2026` bucket `b:131` (`km 32.8`), local ~120 m detours share a midpoint bucket with two `2,486 m` shortcuts (`#31`, `#32`). Standard even-length averaging (`(136 + 2486) / 2 = 1311`) or one-sided upper caps would absorb macro-shortcuts into local reroute clusters. Using the **lower median** `sortedArcs[(n - 1) >> 1]` plus a **symmetric** scale check prevents cross-scale absorption in both directions.
   - Similarly, on `b:620`, 3 longer `probable` cuts (`medArc = 389 m`) coexist with 16 short `uncertain` 2-fix chords (`medArc = 64 m`). Anchoring the bucket's arc scale on primary (`confirmed + probable`) cuts whenever `>= minRiders` primary inlier riders exist prevents `uncertain` chords from hijacking and breaking primary cluster mutes.

3. **`uncertain` (2-fix sparse chords) dominates 30 s events and must be opt-in.**
   - On `poznanska_korba_2026`, `confirmed + probable` yields 617 cuts (8 clusters with `>= 3` riders, led by km 11.5 at 302/330 = 92%), whereas `uncertain` adds 4,540 sparse-chord cuts (200+ riders at routine bends like km 18.8/18.9).
   - Defaulting both Course Audit and Rider Triage to **`confirmed + probable`** (with a single opt-in toggle **"Include uncertain (2-fix sparse)"**) keeps race-day reroutes and multi-fix bypasses crystal clear while still exposing `uncertain` rates per 100 riders in the Event Summary and allowing organizers to opt in to inspect/mute 2-fix sparse clusters too.

---

## 3. Architecture & Module Boundaries

### 3.1 New Pure Module: `src/triage.js` (Classic UMD)

Mirrors `src/matching.js`: classic IIFE attaching `window.CTTriage` in browsers and exporting CommonJS in Node. Zero DOM, zero Leaflet, zero `localStorage`.

| Export | Purpose |
|---|---|
| `CLUSTER_BUCKET_M = 250` | Midpoint spatial bucket width (meters). |
| `CLUSTER_ARC_MAX_RATIO = 3`, `CLUSTER_ARC_MIN_SLACK_M = 500` | Symmetric outlier-arc compatibility parameters. |
| `FAST_SPEED_KMH = 54` | Matches `Math.round(CTMatching.CUT_MAX_PATH_SPEED * 3.6)`. |
| `TIER_ORDER` | `{ confirmed: 0, probable: 1, uncertain: 2, artifact: 3 }`. |
| `isRealRider(rider)` | Returns `!!rider && String(rider.bib) !== "0"`. Skips synthetic upload slot. |
| `cutMidpoint(cut)` / `clusterBucket(cut)` / `clusterIdForBucket(bucket)` | Deterministic key `"b:" + Math.round((cut.km + cut.arc / 2) / 250)`. |
| `cutSpeedKmh(cut)` / `isFastCut(cut)` | Returns `Math.round((cut.path / cut.dur) * 3.6)` (or `null` for `artifact` or non-positive `dur`/`path`); `isFastCut(cut)` is `kmh != null && kmh > FAST_SPEED_KMH`. Shared with `verifier.html`'s `fmtFastSpeed` for exact rounding parity. |
| `buildCourseClusters(riderEntries, opts)` | Pure clustering helper (called by `analyzeEventTriage` and directly testable). |
| `analyzeEventTriage(riderEntries, opts)` | Pure aggregator taking `riderEntries` (`[{ rider, cuts }]`) and `{ mutedIds, includeUncertain, showMuted, minRiders }`. Returns `{ totalRiders, summary, clusters, mutedClusterIds, mutedCutsCount, riders }`. |
| `runChunkedScan(items, processItem, opts)` | Async chunked runner (`setTimeout(fn, 0)` default scheduler) supporting both `chunkSize` and `maxChunkMs` per-slice upper bounds, `isCancelled()`, and `onProgress(done, total)`. |

#### Cluster Membership, Symmetric Outlier Guard & Cross-Tier Mute Semantics
1. **Deterministic bucket key:** `bucket = Math.round((cut.km + cut.arc / 2) / 250)`, `id = "b:" + bucket`, `centerKm = bucket * 250` (displayed as `km ${(centerKm / 1000).toFixed(1)}`, so Korba 2026 `b:46` renders cleanly as `km 11.5`; `midKm` holds median midpoint for deterministic tie-breaks).
2. **Symmetric arc compatibility & lower-median anchor:**
   - `lowerMedian(nums)` picks `sorted[(sorted.length - 1) >> 1]` (never averages across a bimodal gap like `[116, 136, 2486, 2486]`).
   - `arcCompatible(arc, anchor)` returns:
     `arc <= Math.max(anchor * 3, anchor + 500) && anchor <= Math.max(arc * 3, arc + 500)`.
   - `minRiders = opts.minRiders ?? (totalRiders >= 5 ? 3 : 2)`.
3. **Primary-anchored bucket resolution (prevents cross-tier mute hijacking):**
   - Collect all non-artifact cuts (`confirmed`, `probable`, `uncertain`) per bucket.
   - First evaluate the bucket's primary cuts (`confirmed` + `probable`): compute `anchorPrim = lowerMedian(primArcs)`, filter primary cuts via `arcCompatible(c.arc, anchorPrim)`, and count distinct primary inlier riders.
   - If `primInlierRiders.size >= minRiders`, set `bucketAnchor = anchorPrim`; otherwise set `bucketAnchor = lowerMedian(allNonArtifactArcs)`.
   - Filter the bucket's non-artifact cuts via `arcCompatible(c.arc, bucketAnchor)` to get `allInliers`, and subset to `primary` (`confirmed + probable`) when `includeUncertain` is false (`scopedInliers`).
   - **Post-filter qualification & stats:** Every cluster metric (`riders`, `pct`, `cutsCount`, `tierCounts`, `medArc`, `medSaved`, `isDetour`, `repCut`) and the `riders >= minRiders` threshold are computed **exclusively on surviving inlier cuts**.
   - `isDetour = Math.round(medSaved) < 0` (so `medSaved === 0` never displays `"Detour saved 0 m"`).
4. **Mute consistency & visibility guarantee:**
   - For any bucket ID in `mutedIds`, **all cuts in `allInliers`** are added to `mutedCutSet`. Because `bucketAnchor` is primary-anchored whenever a primary cluster exists, muting a primary cluster always mutes its primary cuts (plus scale-compatible `uncertain` cuts of the same reroute) and never gets hijacked by short `uncertain` chords; muting an `uncertain`-only bend still protects larger primary shortcuts at the same midpoint.
   - **No orphaned mutes:** Any bucket ID in `mutedIds` that still has `>= 1` cut in `allInliers` is **always** included in the returned `clusters` array (marked `muted: true`, bypassing `minRiders` and `includeUncertain: false`, using `scopedInliers.length ? scopedInliers : allInliers` for display stats and showing its tier counts e.g. `200 uncertain`), so every active mute affecting Event Summary remains visible and individually unmutable in Course Audit. Any stale ID in `mutedIds` with 0 cuts remains clearable via `"Unmute all (N)"`.
   - Muting never mutates `entry.cov.cuts` or alters the single-rider Rider tab; it only filters the Event Triage metrics and Rider Triage list.
5. **Event Summary Metrics (`summary`):**
   - Computed over **unmuted** cuts across all scanned real riders (`totalRiders`):
     - `flaggedPrimaryRiders`: distinct riders with `>= 1` unmuted `confirmed` or `probable` cut (rendered in the Event Summary header).
     - Per tier (`confirmed`, `probable`, `uncertain`): `{ riders, cuts, ratePer100 }` where `ratePer100 = totalRiders ? Number(((100 * riders) / totalRiders).toFixed(1)) : 0`.
     - `mutedCutsCount` and `mutedRidersCount` shown transparently whenever `> 0`.
6. **Rider Triage Ranking (`riders`):**
   - Eligible cuts per rider: `confirmed` + `probable` (plus `uncertain` if `includeUncertain`), excluding `mutedCutSet` unless `showMuted` is true.
   - Within each rider, cuts sort by: `TIER_ORDER[conf]` asc → `arc` desc → `saved` desc → `km` asc. `topCut = cuts[0]`.
   - Riders sort by: `TIER_ORDER[bestTier]` asc → `maxArc` desc → `maxSaved` desc → `cuts.length` desc → numeric `bib` asc.
   - Each item carries `{ rider, bestTier, cuts, topCut, maxArc, maxSaved, tierCounts, hasFast, fastMaxKmh, allMuted }`. The UI surfaces the `avg N km/h — fast / motorized` badge whenever `item.hasFast` is true (even if a smaller `confirmed` cut outranked a faster `probable` cut as `topCut`).
7. **`runChunkedScan` dual-cap semantics:**
   - Checks `isCancelled()` before **every** item (never after processing an extra item on cancel).
   - Processes at least 1 item per slice and yields via `schedule(step)` as soon as `sliceCount >= chunkSize || (maxChunkMs != null && Date.now() - sliceStart >= maxChunkMs)`.
   - Returns `{ cancelled, completed, total }` (strictly warms `cache`; no redundant snapshot array retained in `triageState`).

---

### 3.2 `verifier.html` Integration & Lifecycle

#### Script Loading
- Add `<script src="src/triage.js"></script>` immediately after `<script src="src/matching.js"></script>`.
- Update VM sandbox harnesses in `checks/load.test.mjs`, `checks/deeplink.test.mjs`, and `checks/rating.test.mjs` to execute `src/triage.js` right after `src/matching.js` (mirroring the static `<script>` tags).
- Delegate `fmtFastSpeed(c)` in `verifier.html` to `CTTriage.cutSpeedKmh(c)` / `CTTriage.isFastCut(c)`.

#### Sidebar Layout, XSS Safety & Responsive Behavior
- Add a clean 2-tab bar `#modeTabs` (`Rider` | `Event triage`) directly below `<h1>` in `#sidebar`:
  - **Hidden in HTML by default** (`hidden`), shown only by `init()` in non-rating mode. `initRating()` also explicitly sets `modeTabs.hidden = true; triagePane.hidden = true;` (defending against test stubs whose default `hidden` is `false`).
  - `#copyLink` remains directly visible above the tab panes whenever `!ratingMode() && event && currentRider`, so selecting a rider/cut from **either** tab immediately exposes the updated `?event=...&rider=...&cut=...` shareable link with zero UI duplication.
  - **`Rider` pane (`#riderPane`)**: wraps existing rider search/list, `#riderToggle`, `#verdict`, `#evidence`, `#detailsBox`, Threshold/Strava `<details>`, and Legend `<details>`. Behavior is 100% unchanged.
  - **`Event triage` pane (`#triagePane`, hidden until tab selected)**:
    1. **Scan header**:
       - Idle: `Scan event` button + helper text (`Scans N tracked riders locally in your browser.`). If `0` real riders (course-only event like `grasuj_4_2026`), disables scan with a helpful note.
       - Scanning: progress bar + `Scanning 45 / 330 riders…` + `Cancel` button.
       - Cancelled: `Scan paused at 45 / 330 riders (cached — click Scan event to resume)`.
       - Done: `Scanned 330 riders` + compact `Rescan` button.
    2. **Active rider strip (`#triageSelected`, hidden until a rider is selected)**:
       - Synced inside `selectRider()` regardless of which tab is active.
       - Shows `Selected: #145 Name` (via `textContent`) + compact `Open rider details →` button (switches to `Rider` tab for full stats & Strava 1 s upload).
    3. **Event Summary card (`#triageSummary`)**:
       - Header: `330 riders scanned · N flagged (confirmed/probable)`.
       - Clean 3-row table: `Confirmed`, `Probable`, `Uncertain (2-fix sparse)` with `N riders` and `X.X / 100` rate columns.
       - Muted counter line when `mutedCutsCount > 0`.
       - Explicit triage disclaimer note: *"Sparse platform flags are triage signals to inspect or request a 1 s GPX — not proof of cheating."*
    4. **Course / Reroute Audit section (`#triageAudit`)**:
       - Distinct heading (`Course / reroute audit`) + compact `Unmute all (N)` button (shown whenever `mutedIds.size > 0`).
       - Subtitle: *"Locations where multiple riders diverged — check for race-day reroutes or GPX mismatches. Separate from individual rider flags."*
       - **Valid non-nested markup:** each cluster row is a flex `<div class="triage-cluster">` containing **two sibling `<button type="button">` elements** (never nested buttons):
         - `.triage-cluster-main`: `km 11.5 — 302 / 330 riders (92%)` and neutral geometric sub-line `Detour +2,885 m longer · arc 585 m · 302 probable` (or `Skipped arc · saved 74 m · arc 139 m · 64 probable` — never `"Shortcut"` inside Course Audit). Clicking clears & draws the representative course arc on `triageLayer` (teal `#00838f`, weight `7`) and flies the map to its bounds with an `escHtml`-escaped Course-Audit popup — **without** mutating `currentRider` or `activeCutKm`.
         - `.triage-mute-btn`: compact (`13px`, `min-height: 44px`) `Mute reroute` / `Unmute` button. Muted clusters remain visible with muted styling + `Muted` badge so any individual cluster can be unmuted in one click.
    5. **Rider Triage List section (`#triageRiders`)**:
       - Heading (`Rider triage`) + matched count.
       - Two checkboxes backed by explicit JS state (`triageOpts = { includeUncertain: false, showMuted: false, showAllRiders: false }`, never trusting proxy stub `.checked`): `Include uncertain (2-fix sparse)` and `Show muted reroutes`.
       - Ranked rider rows (initial cap 50 with a `Show all N riders` button):
         - `.active` highlight on the currently selected `currentRider` so organizers keep their place while stepping through flagged riders.
         - Tier badge (`confirmed` / `probable` / `uncertain`), rider name + `#bib` (+ `· GPX` if uploaded), cut count.
         - Top cut summary: `km 159.7 · arc 2,449 m · saved 777 m` (or `+2,885 m longer`) + `avg N km/h — fast / motorized` badge whenever `item.hasFast` is true.
         - Clicking calls `selectRider(rider)` + `flyToCut(topCut)` (staying in the `Event triage` tab while updating `activeCutKm` and `#copyLink`).
  - **XSS safety:** Every triage DOM node in `#triageSelected`, `#triageSummary`, `#triageAudit`, and `#triageRiders` is created with `document.createElement` + `textContent` (no `innerHTML` with `rider.name`, `rider.bib`, or `event.name`). A small `escHtml(s)` helper escapes all text interpolated into Leaflet `bindPopup(...)` strings.
  - **Compact button styling & mobile fit:** Secondary triage buttons (`Mute reroute`, `Unmute all`, `Open rider details →`, `Rescan`) override the global `16px` button rule with `font-size: 13px; padding: 6px 10px; min-height: 44px` so they fit cleanly in the `340px` desktop sidebar and `@media (max-width: 720px)` bottom sheet.

#### Chunked Scan, Cache Reuse, Map Layer & Race Safety
- **Dedicated map layer (`triageLayer`):** cleared in **all four** transitions: `loadEvent()`, `selectRider()`, `setSidebarTab("rider")`, and `startTriageScan()`.
- **Cache as single source of truth:** `runChunkedScan` strictly warms `cache` via `entryOf(r, sourceOf(r))`. `refreshTriageView()` always reads live `entryOf(r, sourceOf(r)).cov.cuts` for `event.riders.filter(CTTriage.isRealRider)`:
  - Clicking any rider after (or after cancelling) a scan is instant; resuming a cancelled scan skips cached riders in `< 1 ms`.
  - Both `applyUploadedTrack()` (whenever `same && triageState && triageState.status === "done"`, even if `currentRider !== rider`!) and `setActiveSource()` call `refreshTriageView()` so uploaded 1 s tracks immediately update triage counts, clusters, and rankings without rescanning the field.
  - `refreshRiderDots()` is called **once** on scan completion or cancellation (never per chunk).
- **Monotonic generation guard (`triageSeq`):**
  - Incremented in `startTriageScan()`, `cancelTriageScan()`, and `loadEvent()`.
  - `isCancelled: () => seq !== triageSeq || event !== targetEvent`.
  - `loadEvent()` increments `triageSeq++`, clears `triageLayer`, resets `triageState` to idle for the new event, loads the new event's muted IDs from `localStorage`, and **immediately re-renders `#triagePane`** (clearing old summary/audit/riders DOM and hiding `#triageSelected`) so switching events while on the `Event triage` tab never leaves stale DOM behind.
  - Re-picking the *already loaded* event from Stage 1 (which skips `loadEvent()`) preserves the completed scan.
- **`localStorage` persistence:**
  - Key: `verifier.triage.muted.v1.<eventName>` storing a JSON array of cluster ID strings (removed when empty), with an in-memory `mutedFallback` Map when `localStorage` is unavailable or throws.

#### Strict Mode Isolation (`?rating=1`)
- `#modeTabs` and `#triagePane` are `hidden` in HTML and forced `hidden = true` in `initRating()`.
- `startTriageScan()` and `setSidebarTab()` no-op when `ratingMode()` is true.
- `loadEvent()` never reveals `#modeTabs` or renders triage state in rating mode.
- Zero event-wide stats, cluster counts, or triage DOM are ever computed or exposed in blind rating mode.

---

## 4. Test & Verification Plan

### 4.1 New Unit & Contract Test Suite: `checks/triage.test.mjs`
Wired into `.github/workflows/checks.yml` and `AGENTS.md`:
1. **Pure `src/triage.js` unit tests:**
   - `isRealRider` filters synthetic `bib === "0"` (string & number).
   - 250 m midpoint clustering unifies cuts straddling a 200 m start-km boundary (mirroring Korba 2026 km 11.5) into one stable `"b:46"` (`centerKm = 11500`) cluster with exact field denominator and `%`.
   - **Bimodal & asymmetric outlier-arc guards:** (a) `[116, 136, 2486, 2486]` (Korba 2026 `b:131` shape) keeps lower-median anchor `136`, excludes the two `2,486 m` shortcuts, and drops the bucket when `< minRiders` inliers remain; (b) `[200, 6000, 6000]` excludes the unrelated `200 m` wiggle symmetrically and drops the bucket below `minRiders = 3`.
   - **Cross-tier mute stability & non-orphaning:** (a) a bucket with 3 primary `800 m` cuts + 20 `80 m` `uncertain` chords stays primary-anchored so muting it reliably mutes the 3 primary cuts; (b) muting an `uncertain`-only bend while `includeUncertain = true` and then unchecking `includeUncertain` keeps that muted cluster visible in `clusters` so it can be individually unmuted.
   - Muting filters cuts from summary counts, rates per 100 riders, and the Rider Triage list without mutating input cut arrays; `showMuted: true` reveals them tagged as muted; unmuting restores them cleanly; `isDetour` is false when `medSaved === 0`.
   - Rider ranking order: `confirmed` → `probable` → `uncertain`, then `maxArc`, `maxSaved`, cut count, numeric `bib`; rounded speed parity (`54.2 km/h` → `54` is NOT fast; `54.6 km/h` → `55` IS fast; `artifact` never fast; `hasFast` detects fast secondary cuts even when `topCut` is slower).
   - `runChunkedScan`: dual-cap chunking (`chunkSize` + `maxChunkMs`), progress callbacks, immediate pre-item cancellation mid-scan, and empty input (`0` riders).
2. **Real-data smoke test on `zimowy_szwung_2026_50`:**
   - Runs `CTTriage.analyzeEventTriage` on the real `zimowy_szwung_2026_50` bundle (fast, <250 ms in CI), verifying km 14.5 (`7 / 12` = 58%) cluster detection and mute filtering.
3. **`verifier.html` VM contract tests:**
   - `?rating=1` keeps `#modeTabs` and `#triagePane` strictly hidden and blocks `startTriageScan()`.
   - Mid-scan event switch (`selectEvent`) aborts the old scan cleanly via `triageSeq`, clears `triageLayer`, and resets `#triagePane` DOM to idle for the new event without leaking old results.
   - Clicking a Course-Audit cluster highlights `triageLayer` without mutating `activeCutKm`; calling `selectRider()` or switching back to the `Rider` tab clears `triageLayer`.
   - Clicking a Rider Triage row selects the rider, flies to their top cut, and updates `activeCutKm` so `buildShareUrl` produces `?event=...&rider=...&cut=...`.
   - HTML metacharacters in `rider.name` (`<img src=x onerror=1>`) render inertly via `textContent` / `escHtml`.
   - Muted reroutes persist in `localStorage` per event and degrade cleanly to in-session fallback when `localStorage` throws.

### 4.2 Existing Suites & 61-Sample Regression
- `node --test checks/load.test.mjs checks/layer0.test.mjs checks/rating.test.mjs checks/deeplink.test.mjs checks/triage.test.mjs`
- `node scripts/check_rating_regression.mjs` (confirming `src/matching.js` hash & all 61 pinned ratings untouched)
- `node checks/reconstruct.test.mjs`
- `python3 checks/test_fit_reader.py`
- `python3 -m unittest checks.test_corridor`
- `python3 -m unittest checks.test_export_sledzkropki`

### 4.3 Live Browser Visual Verification (`agent-browser`)
Against a temporary `python3 -m http.server` (cleaned up via `trap EXIT`) with an isolated `agent-browser` session:
- Open `poznanska_korba_2026`, switch to **Event triage**, click **Scan event**, verify progress & completion across 330 riders.
- Verify **km 11.5** (`302 / 330 riders (92%) · Detour +2,885 m longer`) appears at the top of Course / Reroute Audit.
- Click **Mute reroute** on km 11.5 and verify the Rider Triage list immediately drops the 302 reroute-only riders and reflects the muted count.
- Click a top remaining flagged rider, verify map flies to their cut and **Copy link** is ready.
- Save screenshot to gitignored `reports/triage-verify-korba2026.png` and inspect visually.
- Open `?rating=1` and verify `#modeTabs` and `#triagePane` are strictly hidden.

---

## 5. Explicit Non-Goals

Per [`docs/product-vision.md`](../../product-vision.md):
- **No changes to `src/matching.js`:** no detector threshold tuning, no `detector_hash` change, no Layer-1 map/water vetoes.
- **No crowd-hotspot badges inside individual rider cut popups:** multi-rider clustering lives exclusively in the separate Course / Reroute Audit section.
- **No auto-muting or silent hiding of reroutes:** organizers must explicitly click "Mute reroute" (and can always see and unmute acknowledged clusters).
- **No Web Workers or build step:** keep classic `<script>` loading compatible with `file://` (where Web Workers fail due to same-origin restrictions).
- **No automatic scan on event load:** large 330-rider events take ~10 s; scanning starts only when the organizer clicks **Scan event**.
