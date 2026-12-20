# KhanijDrishti — hackathon POC

Mining and sand enforcement from satellite data · **Jensen-vdia Energies**

KhanijDrishti is a mining-surveillance investigation POC. It combines a CesiumJS operations globe with a georeferenced 3D terrain workspace. Uploaded DEM/DSM elevation data is rendered as the analysis mesh; satellite and street imagery provide map context only. DEM comparison metrics are preliminary. Permits, e-TPs, alerts and the built-in terrain preview may be **simulated**; the app does not independently determine illegality.

The terrain workflow accepts single-band GeoTIFF DEM/DSM data only. LAS/LAZ point-cloud upload, processing and visualization are intentionally out of scope. The browser renders a compact georeferenced elevation grid in CesiumJS and can export the displayed surface as GLB.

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

From a WSL shell instead: mount the share once (`sudo mkdir -p /mnt/z && sudo mount -t drvfs Z: /mnt/z`), then `scripts/sync_data.sh` and `docker compose up --build`.

**Why copy the data?** Docker Desktop cannot see mapped network drives, so the app reads a local copy in `.\data`. Only the records and PNG images are copied, not the 26 GB of GeoTIFFs.

## Folder layout

```
api/            FastAPI + loader (Python 3.12)
  app/main.py     endpoints
  app/load.py     loads data into PostGIS
  app/schema.sql  tables
frontend/       React + TypeScript + CesiumJS web app (see frontend/README.md)
web/            old single-page placeholder, no longer used (safe to delete)
scripts/        sync_data, reset_demo
data/           local copy of the data pack (not in git)
DATA_CONTRACT.md  formats agreed between AI, backend and frontend
```

## Team

| Role | Owns |
|---|---|
| Senior Developer | database, API, rules engine, case files, notices, merges |
| Developer | React + CesiumJS app, dashboard, 3D twin, mobile view |
| AI Engineer | models M1–M6, writes outputs to `14_app_data/` per the data contract |

`main` always runs. One feature branch per task; the Senior Developer merges. Anything simulated carries a **Simulated** tag in the UI.

## DEM terrain workspace

The default **Operations** view shows AOIs, permits, alerts and satellite context. **Terrain studio** starts with a clearly labelled synthetic example; upload compatible before/after GeoTIFF DEMs in the survey panel to run preliminary change analysis. The API automatically reprojects inputs to a local metre-based UTM CRS and aligns pairs to their shared horizontal grid. This does not guarantee true feature co-registration or resolve unknown vertical units/datum. The app reports preliminary cut/fill estimates, changed area and threshold; it does not determine legality.

CesiumJS renders both the operations globe and terrain mesh. Terrain studio keeps the imagery globe visible when no DEM is loaded; the uploaded elevation grid—not basemap elevation—is the analysis surface. The default theme basemap uses Esri World Street Map in light mode and Esri World Dark Gray in dark mode, following the app theme toggle; Esri World Imagery remains available as a satellite option. Verify provider availability, terms and attribution before operational deployment. Set `VITE_TERRAIN_DEMO_ENABLED=false` in `frontend/.env.local` for Vite development, or in the Compose `.env` before building the web image, to hide the synthetic terrain fixture.

For offline conversion, install `api/requirements.txt` and run:

```bash
# Convert one GeoTIFF to a compact height grid for CesiumJS mesh rendering
python tools/dem_to_mesh.py --dem terrain.tif --out terrain.json

# Compare aligned before/after DEMs and write a mesh-ready change grid + metrics
python tools/dem_to_mesh.py --before before.tif --after after.tif --out change.json --min-change 0.10
```

The FastAPI endpoints are `POST /terrain/mesh` (one DEM) and `POST /terrain/analyze` (before/after pair). The frontend uses `/api/terrain/analyze`. The output GLB from the workspace is a visualization derivative; the source GeoTIFF remains the analytical input. No LAS/LAZ tools are included.
