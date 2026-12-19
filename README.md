# KhanijDrishti — hackathon POC

Mining and sand enforcement from satellite data · **Jensen-vdia Energies**

Detects illegal mining and sand extraction, measures the volume removed, checks it against permits and e-Transit Passes, and produces a case file and a notice in Marathi and English. Permits, e-TPs, alerts and close-up radar are **simulated** for the POC.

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
