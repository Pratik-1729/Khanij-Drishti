# Phase 4 consolidated verification

## Local checks already run

- API suite: `api/.venv/bin/python -m unittest discover -s api/tests -v` — **39 tests passed**.
- Frontend: `cd frontend && npm run build` — TypeScript and production build passed.
- Repository data review: **33/33** single DEMs prepared; **22/22** adjacent pairs aligned and generated mesh-ready grids; details in [`phase4-tiff-review.md`](phase4-tiff-review.md).
- `git diff --check` and Python compilation passed.

## One Compose/browser pass (deployment-dependent)

Docker is unavailable in the implementation sandbox, so run this once in the user's Compose environment after applying the branch:

1. Start the normal app stack and confirm API, worker, RabbitMQ, PostGIS, and MinIO are healthy.
2. Open Terrain analysis. Upload a repository TIFF in **Build one mesh** mode. Wait for the worker result; confirm a single georeferenced surface appears on the Cesium globe/basemap, not a change-volume layer. Inspect **DEM metadata & overlap quality**: source CRS, dimensions, valid/NoData fraction, vertical units/datum, and prepared CRS should be visible.
3. Upload an adjacent pair (for example the Tapi/Jalgaon SRTM 2000 → ALOS 2006–2011 pair) in **Compare pair** mode. Confirm before/after/difference modes render over the correct AOI, NoData holes remain transparent, and common-grid overlap/quality warnings appear. The missing vertical reference must leave volume interpretation preliminary; do not treat displayed exploratory sums as surveyed volumes.
4. Check job status reaches complete, source originals are retained, and refresh/reopen the completed result using its job capability. Verify result JSON/DB job summary carries provenance and quality metadata. Download the mesh if desired and confirm it remains georeferenced.
5. For a safe non-live-volume test, the deterministic cut/fill fixtures are covered by `test_dem_pair_cut_volume_uses_threshold_and_pixel_area` and `test_known_fill_volume`; they do not need operational source files.

Do not change Cesium's globe/basemap to the uploaded analysis mesh. Provider/imagery verification is intentionally outside this phase because no production provider credentials/terms were verified.
