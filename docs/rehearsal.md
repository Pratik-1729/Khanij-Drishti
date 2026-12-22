# Demo rehearsal checklist

Run this twice, end to end, before each demo (plan 15.6). Everything shown is SIMULATED unless the
screen says otherwise; say so out loud once at the start.

## Before the rehearsal (10 minutes)

1. `./scripts/demo_up.sh --fresh` in WSL. It must end with **Demo ready.** Every line must be `[ok]`.
2. Open http://localhost:8080 and http://localhost:8000/docs. Note the pending halt recommendation ids
   the script printed.
3. `./scripts/backup_demo.sh` so a clean state can be restored in one minute if a step goes wrong.
4. Laptop: power plugged in, notifications off, browser zoom 100 %, second tab with the backup video.

## Hackathon (5 minutes)

| Time | Step | What to show | Check |
|---|---|---|---|
| 0:00 | Problem | 958 MSS triggers, 51 % inspected; July optical image all cloud | |
| 0:40 | Satellite change | Gadchiroli: lease MH-GAD-ML-202, 32.6 ha of new mine outside its (simulated) line, on forest. Then Chandrapur: 101 has 3.9 ha of new clearing around a working coal pit; 103 has 4.3 ha inside an expired lease | `GET /lease-audit?district=Gadchiroli` |
| 1:30 | Volume | Terrain volume for the demo pit; say "30 m DSM, preliminary" | |
| 2:00 | Reconciliation | MH-CHD-ML-102 over quota (4.40 Mt vs 4.0 Mt) | `GET /leases/MH-CHD-ML-102/reconciliation` |
| 2:20 | Halt | Approve the pending halt for 202 with a reason; case opens | `POST /halt-recommendations/{id}/decision` |
| 2:40 | Notice | Marathi halt order from approved facts only; approve it | `GET /cases/{id}/documents/{doc}` |
| 3:00 | 3D twin | Cut/fill, profile, quota gauge (Developer) | |
| 4:00 | ICCC + environment | Risk ranking; GAD-202 forest loss 54 ha (measured from images) | `GET /risk`, `GET /leases/MH-GAD-ML-202/environment` |
| 4:40 | Ask | Six-month pilot | |

## DGM Nagpur (10–12 minutes)

| Step | What DGM sees | Endpoint |
|---|---|---|
| 1 | ICCC: Chandrapur, Gadchiroli, Nagpur leases, KPIs, royalty at risk (placeholder rates) | `GET /risk`, `GET /reports/executive?format=json` |
| 2 | Lease boundary audit from Sentinel-2 | `GET /lease-audit?district=Gadchiroli` |
| 3 | Lease twin: pit and stockpile volume over time | terrain workspace |
| 4 | Reconciliation → over quota → halt recommendation → officer approves | `/leases/{id}/reconciliation`, `/halt-recommendations` |
| 5 | Environmental ring and EC checklist | `/leases/{id}/environment` |
| 6 | Executive report PDF and evidence manifest hash | `data/demo/report_chandrapur.pdf`, `/cases/{id}/manifest` |
| 7 | Roadmap: L3 vehicle tracking, L4 grade authentication, IoT/ICCC hardware | |

## Things to say every time

- Records, leases, rates and environmental clearances are SIMULATED; satellite scenes are real.
- Satellite change is a candidate for review, not a finding. The system only recommends a halt; an officer decides.
- Royalty figures use placeholder rates until DGM supplies the GR values.

## If something breaks

| Symptom | Fix |
|---|---|
| API not healthy | `docker compose logs api --tail 80`, then `docker compose restart api` |
| Job stuck in queued | `docker compose restart worker` |
| Wrong state after a mistake | `./scripts/restore_demo.sh backups/<stamp>` (about a minute) |
| Anything else | Switch to the backup video; keep talking |

## After each rehearsal

Write down the time per step, any wrong number, and any wording that confused the audience. Fix before the next run.
