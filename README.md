# KhanijDrishti — hackathon POC

Mining and sand enforcement from satellite data · **Jensen-vdia Energies**

KhanijDrishti is a mining-surveillance investigation POC. It combines a 2D operations map with a georeferenced MapLibre 3D workspace; Three.js renders the DEM/change mesh directly as a MapLibre custom layer. DEM comparison metrics are preliminary. Permits, e-TPs, alerts and the built-in terrain preview may be **simulated**; the app does not independently determine illegality.

The terrain workflow accepts single-band GeoTIFF DEM/DSM data only. LAS/LAZ point-cloud upload, processing and visualization are intentionally out of scope. The browser triangulates a compact elevation grid into an interactive Three.js mesh and can export the displayed surface as GLB.

## Run it (Docker, Windows + WSL2)

You need Docker Desktop (WSL2 backend) and the data share mapped as **Z:** (`\\172.25.10.198\meg-nxt\Raj`).

```powershell
cd C:\Users\12411\Desktop\Khanij-Drishti
powershell -ExecutionPolicy Bypass -File scripts\sync_data.ps1   # copies ~1 GB of records + PNGs to .\data
docker compose up --build
```

| What | Where |
|---|---|
| Web app | http://localhost:8080 |
| API docs | http://localhost:8000/docs |
| PostGIS | `localhost:5432`, db/user/password `khanij` |

The API loads the data on first start. To reload everything (before a rehearsal, or after new AI outputs): `scripts\reset_demo.ps1`.

If the API image build repeatedly times out downloading Python wheels, pre-download them into the ignored `api/wheelhouse/` folder from a Linux/Python 3.12 environment matching the Docker target:

```bash
python -m pip download --only-binary=:all: --timeout 300 --retries 10 \
  --dest api/wheelhouse -r api/requirements.txt
```

The API Dockerfile uses a complete local wheelhouse offline; if it is empty or incomplete, it falls back to PyPI with retries and an extended timeout. Keep the downloaded wheels out of Git.

From a WSL shell instead: mount the share once (`sudo mkdir -p /mnt/z && sudo mount -t drvfs Z: /mnt/z`), then `scripts/sync_data.sh` and `docker compose up --build`.

**Why copy the data?** Docker Desktop cannot see mapped network drives, so the app reads a local copy in `.\data`. Only the records and PNG images are copied, not the 26 GB of GeoTIFFs.

## Folder layout

```
api/            FastAPI + loader (Python 3.12)
  app/main.py     endpoints
  app/load.py     loads data into PostGIS
  app/schema.sql  tables
frontend/       React + TypeScript + MapLibre web app (see frontend/README.md)
web/            old single-page placeholder, no longer used (safe to delete)
scripts/        sync_data, reset_demo
data/           local copy of the data pack (not in git)
DATA_CONTRACT.md  formats agreed between AI, backend and frontend
```

## Team

| Role | Owns |
|---|---|
| Senior Developer | database, API, rules engine, case files, notices, merges |
| Developer | React + MapLibre app, dashboard, 3D twin, mobile view |
| AI Engineer | models M1–M6, writes outputs to `14_app_data/` per the data contract |

`main` always runs. One feature branch per task; the Senior Developer merges. Anything simulated carries a **Simulated** tag in the UI.

## DEM terrain workspace

The default **Terrain studio** view starts with a clearly labelled synthetic example so the MapLibre + Three.js interaction can be demoed without the private data share. Upload aligned before/after GeoTIFF DEMs in the right panel to run the preliminary change analysis. Inputs must use the same projected metre-based CRS, dimensions and pixel grid. The app reports cut/fill estimates, changed area and a threshold; it does not estimate uncertainty or infer legality.

The 3D terrain basemap uses a configurable raster-DEM tileJSON URL. Set `VITE_TERRAIN_DEM_TILEJSON` and `VITE_TERRAIN_DEM_ENCODING` in `frontend/.env.local`; see `frontend/.env.example`. The default public MapLibre demo terrain tiles are for demonstration only. Select a production provider with appropriate attribution, availability and data-use terms for deployment.

For offline conversion, install `api/requirements.txt` and run:

```bash
# Convert one GeoTIFF to a compact height grid for Three.js mesh rendering
python tools/dem_to_mesh.py --dem terrain.tif --out terrain.json

# Compare aligned before/after DEMs and write a mesh-ready change grid + metrics
python tools/dem_to_mesh.py --before before.tif --after after.tif --out change.json --min-change 0.10
```

The FastAPI endpoints are `POST /terrain/mesh` (one DEM) and `POST /terrain/analyze` (before/after pair). The frontend uses `/api/terrain/analyze`. The output GLB from the workspace is a visualization derivative; the source GeoTIFF remains the analytical input. No LAS/LAZ tools are included.
