"""Turn prepared LISS-IV scenes into map overlays for the app (Change review, LISS-IV 5 m toggle).

    python ai/liss4_overlays.py --aoi MH_Nagpur_manganese --dates 2024-03-17 2025-02-28

Reads data/05b_liss4/<aoi>/L4_<date>_*.tif (from prepare_liss4.py), reprojects to EPSG:4326 and writes
false-colour PNGs (NIR, red, green; vegetation shows red) with a .bounds.json next to each, in
data/14_app_data/rasters/<aoi>/. The API registers them as layers of kind "liss4_falsecolor" on the
next data load (python -m app.load, or scripts/demo_up.sh --fresh). See DATA_CONTRACT.md section 4.
Imagery: ResourceSat-2/2A LISS-IV, (c) NRSC/ISRO, open data via Bhoonidhi.
"""
import argparse
import json
import pathlib

import numpy as np
import rasterio
from PIL import Image
from rasterio.warp import Resampling, calculate_default_transform, reproject, transform_bounds

ROOT = pathlib.Path(__file__).resolve().parents[1]
CREDIT = "LISS-IV 5 m (c) NRSC/ISRO, Bhoonidhi"


def overlay(src_path: pathlib.Path, out_dir: pathlib.Path, aoi: str, date: str) -> pathlib.Path:
    with rasterio.open(src_path) as s:
        dst_t, w, h = calculate_default_transform(s.crs, "EPSG:4326", s.width, s.height, *s.bounds)
        bands = np.zeros((3, h, w), np.float32)
        for i in range(3):  # green, red, nir
            reproject(rasterio.band(s, i + 1), bands[i], src_transform=s.transform, src_crs=s.crs,
                      dst_transform=dst_t, dst_crs="EPSG:4326", resampling=Resampling.bilinear, dst_nodata=0)
    valid = (bands > 0).all(0)
    rgb = np.zeros((h, w, 4), np.uint8)
    for k, b in enumerate((2, 1, 0)):  # NIR, red, green -> R, G, B
        lo, hi = np.percentile(bands[b][valid], (2, 98))
        rgb[..., k] = (np.clip((bands[b] - lo) / max(hi - lo, 1e-6), 0, 1) * 255).astype(np.uint8)
    rgb[..., 3] = np.where(valid, 255, 0)
    out_dir.mkdir(parents=True, exist_ok=True)
    png = out_dir / f"liss4_{date}.png"
    Image.fromarray(rgb, "RGBA").save(png)
    west, south, east, north = dst_t.c, dst_t.f + dst_t.e * h, dst_t.c + dst_t.a * w, dst_t.f
    meta = {"aoi": aoi, "kind": "liss4_falsecolor", "title": f"{CREDIT}, {date} (false colour)", "date": date,
            "bounds": [round(west, 6), round(south, 6), round(east, 6), round(north, 6)], "crs": "EPSG:4326",
            "simulated": False, "source": src_path.name, "credit": CREDIT}
    png.with_suffix(".bounds.json").write_text(json.dumps(meta, indent=1), encoding="utf-8")
    return png


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--aoi", default="MH_Nagpur_manganese")
    ap.add_argument("--dates", nargs="+", default=["2024-03-17", "2025-02-28"], help="scene dates (before after)")
    ap.add_argument("--data", default=str(ROOT / "data"))
    a = ap.parse_args()
    data = pathlib.Path(a.data)
    out = data / "14_app_data" / "rasters" / a.aoi
    for d in a.dates:
        tifs = sorted((data / "05b_liss4" / a.aoi).glob(f"L4_{d}_*.tif"))
        if not tifs:
            raise SystemExit(f"no prepared LISS-IV scene for {a.aoi} on {d} (run ai/prepare_liss4.py)")
        print(overlay(tifs[0], out, a.aoi, d))


if __name__ == "__main__":
    main()
