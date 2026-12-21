"""Explainable lease risk score and quota engine output (plan section 6.8).

score = sum(weight x value) over cited factors, value in 0..1, total capped at 100.
Weights are set so that one fully developed serious violation alone reaches "high" (>= 50);
lesser signals add up. No hidden model: every factor shows its value, weight, points, detail
and source records, and FULL_AT says where each value reaches 1.0.
"""
from __future__ import annotations

from typing import Any

RISK_VERSION = "risk/1"
HALT_OUTSIDE_M2 = 20000.0   # outside-boundary change that supports a halt recommendation (2 ha)

WEIGHTS = {
    "outside_boundary_change": 60,
    "activity_after_expiry": 60,
    "over_quota": 50,
    "unaccounted_removal": 50,
    "under_declaration": 50,
    "transit_mismatch": 30,
    "environmental_flag": 20,
    "etp_night_passes": 10,
}
# The input at which a factor's value reaches 1.0 (linear from 0 below that).
FULL_AT = {
    "outside_boundary_change": "50,000 m2 (5 ha) of change outside the lease",
    "activity_after_expiry": "any removal after the lease expired",
    "over_quota": "10% above the approved quota",
    "unaccounted_removal": "10% of measured removal without e-TPs (counted once the gap is flagged, >5%)",
    "under_declaration": "15% of dispatch missing from MCDR returns (once flagged, >5%)",
    "transit_mismatch": "10% weighed above e-TP quantity (once flagged, >5%)",
    "environmental_flag": "strongest L5 signal: 5 ha vegetation loss outside, or operating without a valid EC",
    "etp_night_passes": "20% of passes issued at night",
}
LEVELS = ((50, "high"), (25, "medium"), (0, "low"))


def _clamp(x: float) -> float:
    return max(0.0, min(1.0, x))


def _gap(recon, name):
    return next(g for g in recon["gaps"] if g["gap"] == name)


def _check(recon, name):
    return next(c for c in recon["checks"] if c["check"] == name)


def score(recon: dict[str, Any]) -> dict[str, Any]:
    """Risk from a permits.verify/1 result (which carries the boundary audit row)."""
    q = recon["quantities"]
    allowed = q["allowed_t"]["value"] or 1.0
    used = max(q["measured_t"]["value"], q["dispatched_t"]["value"])
    audit = recon.get("boundary_audit")
    env = recon.get("environment")
    outside = float(audit["outside_change_m2"]) if audit else 0.0
    passes = q["dispatched_t"].get("passes") or 0
    night = q["dispatched_t"].get("night_passes") or 0
    night_detail = _check(recon, "etp_night_passes")["detail"]

    def pct(name):
        g = _gap(recon, name)
        return (g["pct_of_reference"] or 0) if g["flagged"] else 0.0

    factors = [
        ("outside_boundary_change", _clamp(outside / 50000.0),
         f"{outside:,.0f} m2 of change outside the lease ({audit['before_date']} to {audit['after_date']})"
         if audit else "No change.detect run for this AOI yet.",
         [f"change.detect:{audit['job_id']}"] if audit else []),
        ("over_quota", _clamp((used / allowed - 1) / 0.10),
         f"{used:,.0f} t used of {allowed:,.0f} t allowed ({recon['quota_state']})", _gap(recon, "over_quota")["sources"]),
        ("unaccounted_removal", _clamp(pct("unaccounted_removal") / 10),
         f"{_gap(recon, 'unaccounted_removal')['value_t']:,.0f} t measured but not dispatched",
         _gap(recon, "unaccounted_removal")["sources"]),
        ("activity_after_expiry", 1.0 if _check(recon, "activity_after_expiry")["status"] == "fail" else 0.0,
         _check(recon, "activity_after_expiry")["detail"], _check(recon, "activity_after_expiry")["sources"]),
        ("under_declaration", _clamp(pct("under_declaration") / 15),
         f"{_gap(recon, 'under_declaration')['value_t']:,.0f} t dispatched but not declared in MCDR",
         _gap(recon, "under_declaration")["sources"]),
        ("transit_mismatch", _clamp(pct("transit_mismatch") / 10),
         f"{_gap(recon, 'transit_mismatch')['value_t']:,.0f} t weighed above e-TP quantity",
         _gap(recon, "transit_mismatch")["sources"]),
        ("etp_night_passes", _clamp((night / passes) / 0.2) if passes else 0.0, night_detail,
         _check(recon, "etp_night_passes")["sources"]),
        ("environmental_flag", float(env["value"]) if env else 0.0,
         env["detail"] if env else "No environmental screening for this lease.", env["sources"] if env else []),
    ]
    out = []
    for name, value, detail, sources in factors:
        weight = WEIGHTS[name]
        out.append({"factor": name, "value": round(value, 3), "weight": weight,
                    "points": round(weight * value, 1), "detail": detail, "sources": sources})
    total = round(min(100.0, sum(f["points"] for f in out)), 1)
    level = next(name for floor, name in LEVELS if total >= floor)

    halt_basis = []
    if recon["quota_state"] == "over":
        halt_basis.append("over_quota")
    if outside >= HALT_OUTSIDE_M2:
        halt_basis.append("outside_boundary_change")
    if _check(recon, "activity_after_expiry")["status"] == "fail":
        halt_basis.append("activity_after_expiry")
    return {
        "risk_version": RISK_VERSION,
        "lease_id": recon["lease"]["lease_id"],
        "district": recon["lease"].get("district"),
        "period": recon["period"],
        "score": total,
        "level": level,
        "quota_state": recon["quota_state"],
        "factors": sorted(out, key=lambda f: -f["points"]),
        "halt_recommended": bool(halt_basis),
        "halt_basis": halt_basis,
        "rules": {"weights": WEIGHTS, "full_at": FULL_AT, "levels": {"high": 50, "medium": 25},
                  "halt": f"quota over, outside-boundary change >= {HALT_OUTSIDE_M2:,.0f} m2, or removal after lease expiry"},
        "simulated": True,
        "disclaimer": "Risk score ranks leases for review. It is not a finding, and a halt is only a "
                      "recommendation until an authorised officer approves it.",
    }
