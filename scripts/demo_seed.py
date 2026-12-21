#!/usr/bin/env python3
"""Seed and smoke-check the demo through the public API (stdlib only, runs in WSL or Windows).

1. Make sure the seed tables are loaded.
2. Run change detection for Chandrapur (Sentinel-2 2024-01-08 vs 2025-12-28) unless a run exists.
3. Raise halt recommendations (they stay pending: the officer approves them live in the demo).
4. Call every endpoint the demo uses and save the executive report PDFs under data/demo/.
"""
from __future__ import annotations

import json
import sys
import time
import urllib.error
import urllib.request
import uuid
from pathlib import Path

API = "http://localhost:8000"
ROOT = Path(__file__).resolve().parent.parent
S2 = ROOT / "data" / "05_sentinel2" / "MH_Chandrapur_coal"
PAIR = ("S2_2024-01-08_cc0.tif", "S2_2025-12-28_cc0.tif")
OUT = ROOT / "data" / "demo"
failures: list[str] = []


def call(method: str, path: str, body: bytes | None = None, headers: dict | None = None, raw=False):
    req = urllib.request.Request(API + path, data=body, method=method, headers=headers or {})
    with urllib.request.urlopen(req, timeout=300) as r:
        data = r.read()
    return data if raw else json.loads(data)


def check(name: str, ok: bool, detail: str = "") -> None:
    print(f"  [{'ok' if ok else 'FAIL'}] {name}{(': ' + detail) if detail else ''}")
    if not ok:
        failures.append(name)


def multipart(fields: dict[str, str], files: dict[str, Path]) -> tuple[bytes, str]:
    b = uuid.uuid4().hex
    parts = []
    for k, v in fields.items():
        parts.append(f'--{b}\r\nContent-Disposition: form-data; name="{k}"\r\n\r\n{v}\r\n'.encode())
    for k, p in files.items():
        parts.append(f'--{b}\r\nContent-Disposition: form-data; name="{k}"; filename="{p.name}"\r\n'
                     f'Content-Type: image/tiff\r\n\r\n'.encode() + p.read_bytes() + b"\r\n")
    parts.append(f"--{b}--\r\n".encode())
    return b"".join(parts), f"multipart/form-data; boundary={b}"


def ensure_change_run() -> None:
    audit = call("GET", "/lease-audit?aoi=MH_Chandrapur_coal")
    if audit["runs"]:
        print(f"  change run already present ({audit['runs'][0]['job_id']})")
        return
    files = {"before": S2 / PAIR[0], "after": S2 / PAIR[1]}
    missing = [str(p) for p in files.values() if not p.is_file()]
    if missing:
        check("Sentinel-2 scenes present", False, ", ".join(missing))
        return
    body, ctype = multipart({"aoi_id": "MH_Chandrapur_coal", "before_date": "2024-01-08",
                             "after_date": "2025-12-28"}, files)
    job = call("POST", "/change/detect", body, {"Content-Type": ctype})
    token = {"X-Job-Token": job["job_access_token"]}
    print(f"  change.detect queued ({job['job_id']}); waiting for the worker...")
    for _ in range(120):
        st = call("GET", f"/jobs/{job['job_id']}", headers=token)
        if st["status"] in ("complete", "failed", "rejected", "cancelled"):
            break
        time.sleep(3)
    check("change.detect completed", st["status"] == "complete", st.get("error_message") or st["status"])


def main() -> int:
    try:
        health = call("GET", "/health")
    except (urllib.error.URLError, ConnectionError) as exc:
        print(f"API not reachable at {API}: {exc}")
        return 1
    print("==> Seed data")
    check("leases loaded", health["leases"] == 9, f"{health['leases']} leases, {health['alerts']} alerts")

    print("==> Satellite change (Chandrapur)")
    ensure_change_run()

    print("==> Halt recommendations")
    scan = call("POST", "/halt-recommendations/scan")
    pending = call("GET", "/halt-recommendations?status=pending")
    check("halt queue", bool(pending), f"{len(scan['created'])} new, {len(pending)} pending")

    print("==> Smoke checks")
    audit = call("GET", "/lease-audit?district=Chandrapur")
    top = audit["leases"][0] if audit["leases"] else {}
    check("lease audit ranks 101 first", top.get("lease_id") == "MH-CHD-ML-101",
          f"{top.get('lease_id')} {top.get('flags')}")
    risk = call("GET", "/risk")
    check("risk ranking", risk["count"] == 9, ", ".join(f"{r['lease_id'][-3:]}={r['score']:.0f}"
                                                      for r in risk["leases"]))
    rec = call("GET", "/leases/MH-GAD-ML-201/reconciliation")
    check("reconciliation GAD-201", "under_declaration" in rec["flags"],
          f"royalty at risk Rs {rec['royalty']['royalty_at_risk_inr'] / 1e7:.1f} cr (placeholder rate)")
    env = call("GET", "/leases/MH-GAD-ML-202/environment")
    check("environment GAD-202", "vegetation_loss_outside" in env["flags"], env["detail"][:70])
    sar = call("GET", "/sar/layers?aoi=MH_Chandrapur_coal")
    check("SAR layers", sar["count"] > 0, f"{sar['count']} layers")
    OUT.mkdir(parents=True, exist_ok=True)
    for district in ("Chandrapur", "Gadchiroli", "Nagpur"):
        pdf = call("GET", f"/reports/executive?district={district}", raw=True)
        (OUT / f"report_{district.lower()}.pdf").write_bytes(pdf)
        check(f"executive report {district}", pdf.startswith(b"%PDF-"), f"data/demo/report_{district.lower()}.pdf")

    print("\nPending halt recommendations (approve one live in the demo):")
    for r in pending:
        print(f"  {r['lease_id']:15} {','.join(r['basis']):28} {r['rec_id']}")
    print("\nWeb app http://localhost:8080   API docs http://localhost:8000/docs")
    if failures:
        print(f"\n{len(failures)} check(s) failed: {', '.join(failures)}")
        return 1
    print("\nDemo ready.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
