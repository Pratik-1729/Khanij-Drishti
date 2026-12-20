#!/usr/bin/env python3
"""Create a compact Three.js-ready terrain grid from one DEM or a DEM pair.

Examples (install api/requirements.txt first):
  python tools/dem_to_mesh.py --dem input.tif --out surface.json
  python tools/dem_to_mesh.py --before before.tif --after after.tif --out change.json

The output is a downsampled JSON height grid; the web client triangulates it into a
Three.js mesh and can export the visible surface as GLB. LAS/LAZ is not supported.
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from api.app.terrain import TerrainInputError, analyze_dem_pair, build_dem_surface  # noqa: E402


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument("--dem", type=Path, help="single DEM GeoTIFF to convert to a terrain surface")
    source.add_argument("--before", type=Path, help="before-survey DEM GeoTIFF")
    parser.add_argument("--after", type=Path, help="after-survey DEM GeoTIFF; required with --before")
    parser.add_argument("--out", type=Path, required=True, help="output Three.js-ready JSON file")
    parser.add_argument("--min-change", type=float, default=0.1, help="minimum change threshold in metres (default: 0.1)")
    args = parser.parse_args()

    if args.before and not args.after:
        parser.error("--after is required when --before is used")
    if args.after and not args.before:
        parser.error("--before is required when --after is used")

    try:
        if args.dem:
            result = build_dem_surface(args.dem.read_bytes())
        else:
            result = analyze_dem_pair(args.before.read_bytes(), args.after.read_bytes(), args.min_change)
        args.out.parent.mkdir(parents=True, exist_ok=True)
        args.out.write_text(json.dumps(result, indent=2, allow_nan=False), encoding="utf-8")
    except (OSError, TerrainInputError) as exc:
        print(f"DEM conversion failed: {exc}", file=sys.stderr)
        return 2

    print(f"Wrote {result['grid']['width']}×{result['grid']['height']} terrain grid to {args.out}")
    print(f"CRS: {result['crs']}")
    if "potential_removed_m3" in result.get("metrics", {}):
        print(f"Potential removed material: {result['metrics']['potential_removed_m3']:,.2f} m³")
        print(f"Potential fill/deposition: {result['metrics']['potential_fill_m3']:,.2f} m³")
    print("The result is a preliminary visualization, not a legal finding or a survey certificate.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
