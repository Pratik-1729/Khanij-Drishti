"""SIMULATED major-mineral mining leases for the DGM Nagpur district demo (plan Phase 5, item 7).

These are not real leases. Lease ids, lessees, boundaries, dates and the planted scenarios are made up
so the lease-boundary audit (L1) and, later, dispatch reconciliation (L2) and the quota engine (L6)
have known cases to find. Chandrapur boundaries are drawn around real Sentinel-2 change (see
_ALIGNED_BOXES); Gadchiroli and Nagpur are placed near the AOI centre until their scenes are run.
None of them is a real lease boundary.

Every lease carries a `planted_scenario` so tests and the demo script know the expected outcome:

  compliant         all checks should pass
  outside_boundary  excavation planned to appear outside the lease boundary (L1)
  expired           lease validity ended before the latest scenes (L2 permit check)
  under_declared    MCDR returns below measured extraction (L2, records generated in Phase 6)
  transit_fraud     e-TP / weighbridge mismatch (L2, records generated in Phase 6)
  over_quota        extraction above the approved mining-plan quota (L6 halt recommendation)

The L2 scenarios only become visible once the Phase 6 weighbridge/MCDR records are generated; the
lease record just names the case to plant.

    python -m app.leases out.geojson   # write the leases as GeoJSON for the AI Engineer / QGIS
"""
import json
import math
import sys

from .aois import AOIS

SCENARIOS = ("compliant", "outside_boundary", "expired", "under_declared", "transit_fraud", "over_quota")
DEFAULT_AUDIT_BUFFER_M = 500

# lease_id, aoi_id, mineral, lessee, valid_from, valid_to, scenario,
# centre offset from AOI centre (dlon, dlat in degrees), size (width, height in km), rotation (degrees)
_LEASES = [
    ("MH-CHD-ML-101", "MH_Chandrapur_coal", "coal", "Simulated Wardha Valley Collieries Ltd",
     "2012-04-01", "2042-03-31", "outside_boundary", (-0.030, -0.030), (1.6, 1.1), 12),
    ("MH-CHD-ML-102", "MH_Chandrapur_coal", "coal", "Simulated Irai Coal Mining Pvt Ltd",
     "2010-07-01", "2040-06-30", "over_quota", (0.025, -0.025), (1.4, 1.2), -8),
    ("MH-CHD-ML-103", "MH_Chandrapur_coal", "limestone", "Simulated Rajura Cement Minerals Ltd",
     "2004-01-01", "2024-06-30", "expired", (0.000, -0.045), (1.0, 0.8), 25),
    ("MH-GAD-ML-201", "MH_Surjagarh_Gadchiroli_iron", "iron ore", "Simulated Etapalli Iron Ore Ltd",
     "2007-03-01", "2057-02-28", "under_declared", (-0.015, 0.010), (2.0, 0.9), 35),
    ("MH-GAD-ML-202", "MH_Surjagarh_Gadchiroli_iron", "iron ore", "Simulated Surjagarh Hills Mining Pvt Ltd",
     "2015-11-01", "2045-10-31", "outside_boundary", (0.025, -0.020), (1.2, 0.8), -20),
    ("MH-GAD-ML-203", "MH_Surjagarh_Gadchiroli_iron", "iron ore", "Simulated Bhamragad Ore Traders",
     "2018-01-01", "2048-12-31", "compliant", (-0.035, -0.030), (0.9, 0.7), 5),
    ("MH-NGP-ML-301", "MH_Nagpur_manganese", "manganese ore", "Simulated Ramtek Manganese Ltd",
     "2000-05-01", "2050-04-30", "transit_fraud", (0.010, 0.015), (1.3, 0.7), 15),
    ("MH-NGP-ML-302", "MH_Nagpur_manganese", "manganese ore", "Simulated Kanhan Valley Minerals Pvt Ltd",
     "2011-09-01", "2041-08-31", "compliant", (-0.030, -0.010), (1.1, 0.9), -10),
    ("MH-NGP-ML-303", "MH_Nagpur_manganese", "manganese ore", "Simulated Mansar Ore Works",
     "2009-02-01", "2039-01-31", "over_quota", (0.030, -0.030), (0.9, 0.6), 30),
]


# Chandrapur leases are drawn around real change from the first Compose run of change.detect/1
# (S2 2024-01-08 vs 2025-12-28, dBSI/dNDVI baseline), so the demo audit shows each planted case on
# real satellite change: 101 has a large change area spilling west of its boundary, 102 has change
# only inside, and 103 (expired) has change inside after its expiry. (west, south, east, north), EPSG:4326.
_ALIGNED_BOXES = {
    "MH-CHD-ML-101": (79.2245, 20.0300, 79.2330, 20.0420),
    "MH-CHD-ML-102": (79.2950, 19.9500, 79.3100, 19.9700),
    "MH-CHD-ML-103": (79.2205, 19.9365, 79.2395, 19.9460),
}


# Approved mining-plan quota, tonnes per year (SIMULATED). Monthly quota = annual / 12.
_ANNUAL_QUOTA_T = {
    "MH-CHD-ML-101": 3_000_000, "MH-CHD-ML-102": 2_000_000, "MH-CHD-ML-103": 500_000,
    "MH-GAD-ML-201": 10_000_000, "MH-GAD-ML-202": 1_500_000, "MH-GAD-ML-203": 800_000,
    "MH-NGP-ML-301": 150_000, "MH-NGP-ML-302": 120_000, "MH-NGP-ML-303": 80_000,
}


def _box(west, south, east, north):
    return [[west, south], [east, south], [east, north], [west, north], [west, south]]


def _rectangle(centre_lon, centre_lat, width_km, height_km, rotation_deg):
    """A rotated rectangle as a closed lon/lat ring (good enough for kilometre-scale demo polygons)."""
    km_per_deg_lat = 110.574
    km_per_deg_lon = 111.320 * math.cos(math.radians(centre_lat))
    a = math.radians(rotation_deg)
    ring = []
    for sx, sy in ((-1, -1), (1, -1), (1, 1), (-1, 1), (-1, -1)):
        x, y = sx * width_km / 2, sy * height_km / 2
        xr, yr = x * math.cos(a) - y * math.sin(a), x * math.sin(a) + y * math.cos(a)
        ring.append([round(centre_lon + xr / km_per_deg_lon, 6), round(centre_lat + yr / km_per_deg_lat, 6)])
    return ring


def lease_features():
    """The simulated leases as GeoJSON features (MultiPolygon, EPSG:4326)."""
    feats = []
    for (lease_id, aoi_id, mineral, lessee, valid_from, valid_to, scenario,
         (dlon, dlat), (w_km, h_km), rot) in _LEASES:
        aoi = AOIS[aoi_id]
        lon, lat = aoi["center"]
        feats.append({
            "type": "Feature",
            "geometry": {"type": "MultiPolygon", "coordinates": [[
                _box(*_ALIGNED_BOXES[lease_id]) if lease_id in _ALIGNED_BOXES
                else _rectangle(lon + dlon, lat + dlat, w_km, h_km, rot)]]},
            "properties": {
                "lease_id": lease_id,
                "aoi_id": aoi_id,
                "state": aoi["state"],
                "district": aoi["district"],
                "mineral": mineral,
                "mineral_class": "major",
                "lease_type": "mining lease",
                "lessee": lessee,
                "valid_from": valid_from,
                "valid_to": valid_to,
                "planted_scenario": scenario,
                "audit_buffer_m": DEFAULT_AUDIT_BUFFER_M,
                "approved_annual_quota_t": _ANNUAL_QUOTA_T[lease_id],
                "approved_monthly_quota_t": round(_ANNUAL_QUOTA_T[lease_id] / 12, 1),
                "simulated": True,
            },
        })
    return feats


def main():
    fc = {"type": "FeatureCollection", "name": "SIMULATED_major_mineral_leases", "features": lease_features()}
    text = json.dumps(fc, indent=1)
    if len(sys.argv) > 1:
        with open(sys.argv[1], "w", encoding="utf-8") as f:
            f.write(text)
    else:
        print(text)


if __name__ == "__main__":
    main()
