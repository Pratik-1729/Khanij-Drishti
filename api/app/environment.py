"""L5 environmental screening around leases (plan 6.7, Phase 8).

Three inputs, each replaceable without touching the risk engine:
  * environmental change in the lease's outside ring (vegetation/forest loss, new bare ground, surface-water
    change). The AI engineer publishes it as 14_app_data/l5/env_change.csv; until then a SIMULATED mock with
    planted cases is used and labelled as such.
  * PARIVESH environmental clearance (EC) and SPCB consent to operate (CTO): read-only mock connector.
  * the EC-condition checklist: automatic checks plus officer-entered status (stored in PostGIS).
This is screening, not a compliance determination, and it never raises a halt on its own.
"""
from __future__ import annotations

import csv
from datetime import date
from pathlib import Path
from typing import Any, Protocol

from .config import APP_DATA_DIR

ENV_VERSION = "env/1"
VEG_LOSS_FLAG_HA = 1.0        # vegetation/forest loss outside the lease that raises a flag
VEG_LOSS_FULL_HA = 5.0        # loss at which the risk factor reaches 1.0
WATER_CHANGE_FLAG_HA = 1.0
DISCLAIMER = ("Environmental screening from satellite change and SIMULATED clearance records. It is not a "
              "compliance determination and should be reviewed by an environmental expert.")

# Planted SIMULATED cases (ha in the 500 m outside ring; dates are the change pair).
_MOCK_CHANGE = {
    "MH-CHD-ML-101": {"veg_loss_outside_ha": 4.2, "forest_loss_outside_ha": 0.6, "new_bare_outside_ha": 3.8,
                      "water_change_ha": 0.0},
    "MH-GAD-ML-202": {"veg_loss_outside_ha": 3.6, "forest_loss_outside_ha": 3.1, "new_bare_outside_ha": 2.9,
                      "water_change_ha": 0.2},
    "MH-NGP-ML-303": {"veg_loss_outside_ha": 0.4, "forest_loss_outside_ha": 0.0, "new_bare_outside_ha": 0.5,
                      "water_change_ha": 1.4},
}
_EC_EXPIRY_OVERRIDE = {"MH-CHD-ML-103": "2024-06-30"}            # EC lapsed with the lease
_CTO_EXPIRY_OVERRIDE = {"MH-CHD-ML-103": "2024-06-30", "MH-NGP-ML-301": "2025-03-31"}

CONDITIONS = [
    ("EC-01", "Annual production not to exceed the EC-approved capacity.", "ec_production_cap"),
    ("EC-02", "No mining or vegetation clearance outside the approved lease area.", "veg_loss_outside"),
    ("EC-03", "No disturbance of surface water bodies; maintain a 50 m buffer.", "water_change"),
    ("EC-04", "Valid Consent to Operate from the State Pollution Control Board.", "cto_valid"),
    ("EC-05", "Green belt of 7.5 m along the lease boundary.", None),
    ("EC-06", "Half-yearly compliance report submitted to the regional office.", None),
]


class EnvironmentSystems(Protocol):
    def ec_record(self, lease: dict) -> dict: ...
    def cto_record(self, lease: dict) -> dict: ...
    def env_change(self, lease: dict) -> dict: ...


class MockEnvironmentSystems:
    """Read-only, deterministic, SIMULATED. A CSV in 14_app_data/l5/ replaces the change mock per lease."""

    def __init__(self, override_dir: Path | None = None):
        self._change = {}
        path = (override_dir or APP_DATA_DIR / "l5") / "env_change.csv"
        if path.is_file():
            with path.open(newline="", encoding="utf-8-sig") as fh:
                for row in csv.DictReader(fh):
                    self._change[row["lease_id"]] = row

    def ec_record(self, lease: dict) -> dict:
        lid = lease["lease_id"]
        return {"record_id": f"PARIVESH-EC-{lid}", "source": "PARIVESH (mock)", "simulated": True,
                "ec_number": f"EC/MH/{lid[-3:]}/{str(lease['valid_from'])[:4]}",
                "granted": str(lease["valid_from"]),
                "valid_to": _EC_EXPIRY_OVERRIDE.get(lid, str(lease["valid_to"])),
                "max_annual_production_t": float(lease["approved_annual_quota_t"]),
                "conditions": [{"condition_id": c, "text": t} for c, t, _ in CONDITIONS]}

    def cto_record(self, lease: dict) -> dict:
        lid = lease["lease_id"]
        valid_to = _CTO_EXPIRY_OVERRIDE.get(lid, "2027-03-31")
        return {"record_id": f"SPCB-CTO-{lid}", "source": "MPCB consent register (mock)", "simulated": True,
                "valid_to": valid_to, "renewal_applied": lid == "MH-NGP-ML-301"}

    def env_change(self, lease: dict) -> dict:
        lid = lease["lease_id"]
        if lid in self._change:
            r = self._change[lid]
            return {"record_id": r.get("record_id") or f"L5-{lid}", "source": "14_app_data/l5/env_change.csv",
                    "simulated": str(r.get("simulated", "false")).lower() == "true",
                    "before_date": r.get("before_date"), "after_date": r.get("after_date"),
                    "scenes": [s for s in (r.get("scenes") or "").split(";") if s],
                    **{k: float(r.get(k) or 0) for k in ("veg_loss_outside_ha", "forest_loss_outside_ha",
                                                         "new_bare_outside_ha", "water_change_ha")}}
        base = _MOCK_CHANGE.get(lid, {"veg_loss_outside_ha": 0.2, "forest_loss_outside_ha": 0.0,
                                      "new_bare_outside_ha": 0.3, "water_change_ha": 0.0})
        return {"record_id": f"L5-MOCK-{lid}", "source": "L5 change (mock until AI outputs land)", "simulated": True,
                "before_date": "2024-01-08", "after_date": "2025-12-28", "scenes": [], **base}


def assess(lease: dict, recon: dict | None, systems: EnvironmentSystems, today: date | None = None,
           officer_status: dict[str, dict] | None = None) -> dict[str, Any]:
    """Environmental flags, EC-condition checklist and the 0..1 risk value for one lease."""
    today = today or date.today()
    ec, cto, chg = systems.ec_record(lease), systems.cto_record(lease), systems.env_change(lease)
    period_end = recon["period"]["end"] if recon else today.strftime("%Y-%m")
    months = recon["period"]["months"] if recon else 12
    used_t = (max(recon["quantities"]["measured_t"]["value"], recon["quantities"]["dispatched_t"]["value"])
              if recon else 0.0)
    annual_used = used_t * 12 / months if months else 0.0
    removal_after = recon and next((c for c in recon["checks"] if c["check"] == "activity_after_expiry"),
                                   {}).get("status") == "fail"
    veg = max(chg["veg_loss_outside_ha"], chg["forest_loss_outside_ha"])
    cto_lapsed = cto["valid_to"][:7] < period_end
    ec_lapsed = ec["valid_to"][:7] < period_end

    auto = {
        "ec_production_cap": ("fail" if annual_used > ec["max_annual_production_t"] * 1.0001 else "pass",
                              f"{annual_used:,.0f} t/yr against EC capacity {ec['max_annual_production_t']:,.0f} t/yr",
                              [ec["record_id"]]),
        "veg_loss_outside": ("fail" if veg >= VEG_LOSS_FLAG_HA else "pass",
                             f"{chg['veg_loss_outside_ha']:.1f} ha vegetation ({chg['forest_loss_outside_ha']:.1f} ha "
                             f"forest) lost outside the lease, {chg['before_date']} to {chg['after_date']}",
                             [chg["record_id"], *chg["scenes"]]),
        "water_change": ("fail" if chg["water_change_ha"] >= WATER_CHANGE_FLAG_HA else "pass",
                         f"{chg['water_change_ha']:.1f} ha surface-water change in the ring", [chg["record_id"]]),
        "cto_valid": ("fail" if cto_lapsed else "pass",
                      f"CTO valid to {cto['valid_to']}" + (" (renewal applied)" if cto.get("renewal_applied") else ""),
                      [cto["record_id"]]),
    }
    officer_status = officer_status or {}
    checklist = []
    for cid, text, key in CONDITIONS:
        a = auto.get(key) if key else None
        o = officer_status.get(cid) or {}
        checklist.append({"condition_id": cid, "text": text,
                          "auto_status": a[0] if a else "not_automated", "auto_detail": a[1] if a else None,
                          "sources": a[2] if a else [ec["record_id"]],
                          "officer_status": o.get("status"), "officer_note": o.get("note"),
                          "officer": o.get("officer"), "updated_at": o.get("updated_at")})

    flags = []
    if auto["veg_loss_outside"][0] == "fail":
        flags.append("vegetation_loss_outside")
    if chg["forest_loss_outside_ha"] >= VEG_LOSS_FLAG_HA:
        flags.append("forest_loss_outside")
    if auto["water_change"][0] == "fail":
        flags.append("water_body_change")
    if auto["ec_production_cap"][0] == "fail":
        flags.append("ec_production_cap_exceeded")
    if ec_lapsed and removal_after:
        flags.append("operating_without_valid_ec")
    if cto_lapsed:
        flags.append("cto_lapsed")

    # Risk value: the strongest single environmental signal (they overlap, so they are not added).
    parts = {"vegetation_loss_outside": min(1.0, veg / VEG_LOSS_FULL_HA) if veg >= VEG_LOSS_FLAG_HA else 0.0,
             "water_body_change": 0.6 if "water_body_change" in flags else 0.0,
             "ec_production_cap_exceeded": 0.5 if "ec_production_cap_exceeded" in flags else 0.0,
             "operating_without_valid_ec": 1.0 if "operating_without_valid_ec" in flags else 0.0,
             "cto_lapsed": 0.5 if "cto_lapsed" in flags else 0.0}
    driver = max(parts, key=parts.get)
    value = round(parts[driver], 3)
    detail = ("No environmental flag." if value == 0 else
              f"{driver.replace('_', ' ')}: " + {
                  "vegetation_loss_outside": auto["veg_loss_outside"][1],
                  "water_body_change": auto["water_change"][1],
                  "ec_production_cap_exceeded": auto["ec_production_cap"][1],
                  "operating_without_valid_ec": f"EC valid to {ec['valid_to']}, removal continued after expiry",
                  "cto_lapsed": auto["cto_valid"][1]}[driver])
    sources = sorted({s for c in checklist if c["auto_status"] == "fail" for s in c["sources"]})
    if "operating_without_valid_ec" in flags:
        sources.append(ec["record_id"])
    return {"env_version": ENV_VERSION, "lease_id": lease["lease_id"], "flags": flags, "value": value,
            "detail": detail, "sources": sources, "change": chg, "ec": ec, "cto": cto, "checklist": checklist,
            "thresholds": {"veg_loss_flag_ha": VEG_LOSS_FLAG_HA, "veg_loss_full_ha": VEG_LOSS_FULL_HA,
                           "water_change_flag_ha": WATER_CHANGE_FLAG_HA},
            "simulated": bool(chg["simulated"] or ec["simulated"]), "disclaimer": DISCLAIMER}


_default: MockEnvironmentSystems | None = None


def environment_systems() -> MockEnvironmentSystems:
    global _default
    if _default is None:
        _default = MockEnvironmentSystems()
    return _default
