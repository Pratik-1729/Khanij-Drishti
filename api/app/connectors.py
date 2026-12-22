"""Read-only connectors for the state systems L2 reconciles against (plan Phase 6, item 3).

Interfaces (what a real integration must provide):

  I3MS/I4MS (CSM, Mahakhanij):  etp_monthly, royalty_monthly
  Weighbridge feed:             weighbridge_monthly
  IBM MCDR returns:             mcdr_monthly
  ILMS (lease register):        lease_record
  Survey / measured volume:     survey_volumes   (drone/DGPS or DEM-difference surveys)

Every record has a stable `record_id`, `source` (system name) and `simulated` flag so reconciliation
outputs can cite exactly which records they used. All methods are read-only.

`MockStateSystems` is the only implementation: deterministic SIMULATED records for the demo leases,
with the planted scenarios from app/leases.py built in. If the AI Engineer drops CSVs in
`14_app_data/l2/` (etp_monthly.csv, weighbridge_monthly.csv, mcdr_monthly.csv, royalty_monthly.csv,
survey_volumes.csv, same columns as the mock records) those rows replace the generated ones per lease.
"""
from __future__ import annotations

import csv
import hashlib
from datetime import date
from pathlib import Path
from typing import Protocol

from .config import APP_DATA_DIR
from .leases import lease_features
from .minerals import MINERALS

MONTHS = [f"{y}-{m:02d}" for y in (2024, 2025) for m in range(1, 13)]


class StateSystems(Protocol):
    def lease_record(self, lease_id: str) -> dict | None: ...
    def etp_monthly(self, lease_id: str, start: str, end: str) -> list[dict]: ...
    def weighbridge_monthly(self, lease_id: str, start: str, end: str) -> list[dict]: ...
    def mcdr_monthly(self, lease_id: str, start: str, end: str) -> list[dict]: ...
    def royalty_monthly(self, lease_id: str, start: str, end: str) -> list[dict]: ...
    def survey_volumes(self, lease_id: str, start: str, end: str) -> list[dict]: ...


def _jitter(*parts) -> float:
    """Deterministic value in [-1, 1) from the inputs (no random state, reproducible demos)."""
    h = hashlib.sha256("|".join(map(str, parts)).encode()).digest()
    return int.from_bytes(h[:4], "big") / 2**31 - 1


class MockStateSystems:
    """SIMULATED stand-in for I3MS/I4MS, weighbridges, MCDR, ILMS and surveys."""

    def __init__(self, override_dir: Path | None = None):
        self._leases = {f["properties"]["lease_id"]: f["properties"] for f in lease_features()}
        self._generated = {lid: self._generate(p) for lid, p in self._leases.items()}
        self._overrides = self._read_overrides(override_dir or APP_DATA_DIR / "l2")

    # ---- generation -------------------------------------------------------------------------
    def _generate(self, lease: dict) -> dict[str, list[dict]]:
        lid, scenario = lease["lease_id"], lease["planted_scenario"]
        mineral = MINERALS[lease["mineral"]]
        monthly_quota = lease["approved_annual_quota_t"] / 12
        expiry = date.fromisoformat(lease["valid_to"])
        out = {k: [] for k in ("etp", "weighbridge", "mcdr", "royalty", "survey")}
        quarter_extracted = 0.0
        for month in MONTHS:
            in_2025 = month >= "2025-01"
            active = month <= expiry.strftime("%Y-%m")
            extracted = monthly_quota * (0.85 + 0.08 * _jitter(lid, month, "x"))
            if scenario == "over_quota" and in_2025:
                extracted = monthly_quota * (1.35 + 0.05 * _jitter(lid, month, "q"))
            dispatched = extracted if active else 0.0
            if scenario in ("outside_boundary",) and in_2025:
                dispatched = extracted * 0.75   # a quarter of the removal never gets an e-TP
            if not active:
                extracted = monthly_quota * 0.30   # digging continues after expiry, no passes
            weighed = dispatched * (1 + 0.004 * _jitter(lid, month, "w"))
            if scenario == "transit_fraud" and month >= "2025-04":
                weighed = dispatched * 1.22          # trucks heavier than their passes
            declared = dispatched
            if scenario == "under_declared" and in_2025:
                declared = dispatched * 0.62
            trips = int(dispatched / 25) if dispatched else 0
            night = int(trips * (0.18 if scenario == "transit_fraud" and month >= "2025-04" else 0.01))
            common = {"lease_id": lid, "month": month, "simulated": True}
            out["etp"].append({**common, "record_id": f"I3MS-ETP-{lid}-{month}", "source": "I3MS e-TP (mock)",
                               "passes": trips, "dispatched_t": round(dispatched, 1), "night_passes": night,
                               "rapid_repeat_passes": int(trips * 0.005)})
            out["weighbridge"].append({**common, "record_id": f"WB-{lid}-{month}",
                                       "source": "Weighbridge feed (mock)", "tickets": trips,
                                       "weighed_t": round(weighed, 1)})
            out["mcdr"].append({**common, "record_id": f"MCDR-{lid}-{month}", "source": "IBM MCDR return (mock)",
                                "production_t": round(declared, 1), "despatch_t": round(declared, 1)})
            out["royalty"].append({**common, "record_id": f"I3MS-ROY-{lid}-{month}",
                                   "source": "I3MS royalty (mock)",
                                   "royalty_paid_inr": round(declared * mineral["royalty_inr_per_t"])})
            quarter_extracted += extracted
            if month[-2:] in ("03", "06", "09", "12"):
                volume = quarter_extracted / mineral["bulk_density_t_m3"]
                out["survey"].append({**common, "record_id": f"SURVEY-{lid}-{month}",
                                      "source": "Quarterly drone survey (mock)",
                                      "period_start": f"{month[:4]}-{int(month[-2:]) - 2:02d}",
                                      "volume_m3": round(volume * (1 + 0.02 * _jitter(lid, month, "s"))),
                                      "uncertainty_m3_1sigma": round(volume * 0.05)})
                quarter_extracted = 0.0
        return out

    @staticmethod
    def _read_overrides(folder: Path) -> dict[str, list[dict]]:
        files = {"etp": "etp_monthly.csv", "weighbridge": "weighbridge_monthly.csv", "mcdr": "mcdr_monthly.csv",
                 "royalty": "royalty_monthly.csv", "survey": "survey_volumes.csv"}
        out = {}
        for kind, name in files.items():
            path = folder / name
            if path.is_file():
                with open(path, encoding="utf-8", newline="") as f:
                    out[kind] = [{k: _num(v) for k, v in row.items()} for row in csv.DictReader(f)]
        return out

    def _records(self, kind: str, lease_id: str, start: str, end: str) -> list[dict]:
        if lease_id not in self._leases:
            return []
        rows = self._overrides.get(kind)
        rows = [r for r in rows if r.get("lease_id") == lease_id] if rows else []
        rows = rows or self._generated[lease_id][kind]
        return [r for r in rows if start <= r["month"] <= end]

    # ---- interface --------------------------------------------------------------------------
    def lease_record(self, lease_id: str) -> dict | None:
        lease = self._leases.get(lease_id)
        if not lease:
            return None
        today = date.today().isoformat()
        return {"record_id": f"ILMS-{lease_id}", "source": "ILMS lease register (mock)", "simulated": True,
                "lease_id": lease_id, "lessee": lease["lessee"], "mineral": lease["mineral"],
                "valid_from": lease["valid_from"], "valid_to": lease["valid_to"],
                "status": "expired" if lease["valid_to"] < today else "active",
                "approved_annual_quota_t": lease["approved_annual_quota_t"]}

    def etp_monthly(self, lease_id, start, end):
        return self._records("etp", lease_id, start, end)

    def weighbridge_monthly(self, lease_id, start, end):
        return self._records("weighbridge", lease_id, start, end)

    def mcdr_monthly(self, lease_id, start, end):
        return self._records("mcdr", lease_id, start, end)

    def royalty_monthly(self, lease_id, start, end):
        return self._records("royalty", lease_id, start, end)

    def survey_volumes(self, lease_id, start, end):
        return self._records("survey", lease_id, start, end)


def _num(v):
    if v in ("", None):
        return None
    if v in ("True", "true"):
        return True
    if v in ("False", "false"):
        return False
    try:
        return float(v) if any(c in v for c in ".eE") else int(v)
    except ValueError:
        return v


_default: MockStateSystems | None = None


def state_systems() -> StateSystems:
    global _default
    if _default is None:
        _default = MockStateSystems()
    return _default
