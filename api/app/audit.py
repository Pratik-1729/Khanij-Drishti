"""Lease boundary audit (plan section 6.5, flow F2).

For every lease, change candidates from the latest completed `change.detect` run of its AOI (or one
named run) are split into change **inside** the lease and change in the **outside ring** (the band
`buffer_m` wide around the boundary). Inside change is expected mining activity and feeds L2;
outside change is a boundary-violation *candidate* for officer review. Leases are ranked by outside
area, then inside area.
"""
from __future__ import annotations

import json
from typing import Any
from uuid import UUID

from psycopg.types.json import Jsonb

from .db import cursor, rows

DISCLAIMER = ("Boundary audit from satellite change candidates against SIMULATED lease boundaries. "
              "Outside-boundary change is a candidate for review, not a finding of illegal mining.")


def store_change_run(job_id: UUID, result: dict[str, Any]) -> None:
    """Persist a validated change.detect/1 result so the audit can query it. Idempotent per job."""
    dates = {s["role"]: s.get("acquired") for s in result["sources"]}
    with cursor() as cur:
        cur.execute("DELETE FROM change_runs WHERE job_id=%s", (job_id,))
        cur.execute(
            """INSERT INTO change_runs (job_id, aoi_id, before_date, after_date, method, method_version,
                 contract_version, candidate_count) VALUES (%s,%s,%s,%s,%s,%s,%s,%s)""",
            (job_id, result["aoi_id"], dates.get("before"), dates.get("after"), result["method"]["name"],
             result["method"]["version"], result["contract_version"], result["summary"]["candidate_count"]))
        for f in result["candidates"]["features"]:
            p = f["properties"]
            cur.execute(
                """INSERT INTO change_candidates (job_id, candidate_id, aoi_id, area_m2, mean_dbsi, mean_dndvi,
                     change_score, confidence, review_status, simulated, geom)
                   VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s, ST_Multi(ST_SetSRID(ST_GeomFromGeoJSON(%s),4326)))""",
                (job_id, p["candidate_id"], result["aoi_id"], p["area_m2"], p.get("mean_dbsi"),
                 p.get("mean_dndvi"), p.get("change_score"), p.get("confidence"), p["review_status"],
                 bool(p.get("simulated")), json.dumps(f["geometry"])))


AUDIT_SQL = """
WITH runs AS (
  SELECT DISTINCT ON (aoi_id) * FROM change_runs
  WHERE (%(job_id)s::uuid IS NULL OR job_id = %(job_id)s::uuid)
  ORDER BY aoi_id, completed_at DESC
),
zones AS (
  SELECT l.*, r.job_id, r.before_date, r.after_date, r.method, r.method_version,
         coalesce(%(buffer_m)s::integer, l.audit_buffer_m) AS buffer_m,
         ST_Difference(ST_Buffer(l.geom::geography, coalesce(%(buffer_m)s::integer, l.audit_buffer_m))::geometry,
                       l.geom) AS ring
  FROM leases l LEFT JOIN runs r ON r.aoi_id = l.aoi_id
  WHERE (%(aoi)s::text IS NULL OR l.aoi_id = %(aoi)s::text)
    AND (%(district)s::text IS NULL OR l.district = %(district)s::text)
    AND (%(job_id)s::uuid IS NULL OR r.job_id IS NOT NULL)
),
hits AS (
  SELECT z.lease_id, c.candidate_id, c.change_score, c.review_status,
         ST_Area(ST_Intersection(c.geom, z.geom)::geography) AS inside_m2,
         ST_Area(ST_Intersection(c.geom, z.ring)::geography) AS outside_m2,
         ST_AsGeoJSON(ST_Centroid(c.geom), 6)::json AS centroid
  FROM zones z JOIN change_candidates c
    ON c.job_id = z.job_id AND ST_Intersects(c.geom, ST_Union(z.geom, z.ring))
  WHERE c.review_status <> 'rejected' AND c.area_m2 >= %(min_candidate_m2)s
)
SELECT z.lease_id, z.aoi_id, z.district, z.mineral, z.lessee, z.valid_from, z.valid_to,
       z.planted_scenario, z.simulated, z.buffer_m, round((z.area_ha)::numeric, 2) AS lease_area_ha,
       z.job_id, z.before_date, z.after_date, z.method, z.method_version,
       round(coalesce(sum(h.inside_m2), 0)::numeric, 1) AS inside_change_m2,
       round(coalesce(sum(h.outside_m2), 0)::numeric, 1) AS outside_change_m2,
       coalesce(json_agg(json_build_object(
           'candidate_id', h.candidate_id, 'inside_m2', round(h.inside_m2::numeric, 1),
           'outside_m2', round(h.outside_m2::numeric, 1), 'change_score', h.change_score,
           'review_status', h.review_status, 'centroid', h.centroid)
         ORDER BY h.outside_m2 DESC) FILTER (WHERE h.candidate_id IS NOT NULL), '[]'::json) AS candidates
FROM zones z LEFT JOIN hits h ON h.lease_id = z.lease_id
GROUP BY z.lease_id, z.aoi_id, z.district, z.mineral, z.lessee, z.valid_from, z.valid_to, z.planted_scenario,
         z.simulated, z.buffer_m, z.area_ha, z.job_id, z.before_date, z.after_date, z.method, z.method_version
ORDER BY outside_change_m2 DESC, inside_change_m2 DESC, z.lease_id
"""


def classify(row: dict[str, Any], min_outside_m2: float) -> list[str]:
    """Plain flags for the UI; none of them is a legal finding."""
    if row["job_id"] is None:
        return ["no_satellite_pass"]
    flags = []
    if float(row["outside_change_m2"]) >= min_outside_m2:
        flags.append("outside_boundary_candidate")
    if float(row["inside_change_m2"]) > 0:
        flags.append("inside_lease_activity")
        if row["after_date"] and row["valid_to"] and row["after_date"] > row["valid_to"]:
            flags.append("activity_after_lease_expiry")
    return flags or ["no_change"]


DEFAULT_MIN_CANDIDATE_M2 = 5000.0   # ignore small patches (field and crop noise in the baseline)
DEFAULT_MIN_OUTSIDE_M2 = 10000.0    # 1 ha of outside change raises the flag


def lease_audit(aoi: str | None = None, district: str | None = None, job_id: UUID | None = None,
                buffer_m: int | None = None, min_outside_m2: float = DEFAULT_MIN_OUTSIDE_M2,
                min_candidate_m2: float = DEFAULT_MIN_CANDIDATE_M2) -> dict[str, Any]:
    params = {"aoi": aoi, "district": district, "job_id": job_id, "buffer_m": buffer_m,
              "min_candidate_m2": min_candidate_m2}
    leases = rows(AUDIT_SQL, params)
    for rank, row in enumerate(leases, start=1):
        row["rank"] = rank
        row["flags"] = classify(row, min_outside_m2)
    runs = {r["job_id"]: {k: r[k] for k in ("job_id", "aoi_id", "before_date", "after_date", "method",
                                              "method_version")} for r in leases if r["job_id"]}
    return {
        "filters": {"aoi": aoi, "district": district, "job_id": job_id, "buffer_m": buffer_m,
                    "min_outside_m2": min_outside_m2, "min_candidate_m2": min_candidate_m2},
        "runs": list(runs.values()),
        "lease_count": len(leases),
        "flagged_count": sum("outside_boundary_candidate" in r["flags"] for r in leases),
        "leases": leases,
        "simulated_leases": True,
        "disclaimer": DISCLAIMER,
    }
