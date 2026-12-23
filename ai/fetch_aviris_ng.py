"""Airborne hyperspectral data: AVIRIS-NG flight lines over Indian mining belts (ISRO-NASA campaigns 2016, 2018).

    python ai/fetch_aviris_ng.py search                       # flight lines over every mining AOI (no login)
    python ai/fetch_aviris_ng.py download --aoi JH_Jharia_coal --max-per-aoi 1 --user <earthdata user>
    python ai/fetch_aviris_ng.py download --ids ang20160210t053012

AVIRIS-NG: 425 bands, 380-2510 nm, 4-8 m pixels. NASA archives every flight line, India included, at the ORNL DAAC
("AVIRIS-NG L2 Surface Reflectance"). Search goes through NASA's public CMR catalogue; downloads need a free
Earthdata account (https://urs.earthdata.nasa.gov/users/new): set EARTHDATA_TOKEN, or pass --user (password asked,
never stored). Flight lines are 2-10 GB each, so download one at a time.

The 2016 and 2018 India campaigns flew mostly other mining belts than the DGM Nagpur districts, so the search also
covers the data pack's mining AOIs (Jharia and Korba coal, Joda-Barbil, Bellary-Sandur and Goa iron ore) and two
extra belts flown in 2016 (Hutti gold, Zawar zinc-lead). Each download is clipped to its AOI box and written to:
  data/05c_hyperspectral/<aoi>/AVNG_<date>_<line>.tif    float32 reflectance, the flight line's UTM CRS
  data/05c_hyperspectral/<aoi>/AVNG_<date>_<line>.json   wavelengths (nm), FWHM, source granule
Search results go to data/05c_hyperspectral/<aoi>/aviris_ng_search.json. Needs: requests, rasterio.
"""
from __future__ import annotations

import argparse
import getpass
import json
import os
import re
import sys
import tarfile
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "api"))
from app.aois import AOIS, bbox  # noqa: E402

CMR = "https://cmr.earthdata.nasa.gov/search"
KEYWORD = "AVIRIS-NG L2 Surface Reflectance"
OUT = ROOT / "data" / "05c_hyperspectral"
HALF = 0.08
EXTRA = {  # belts flown in the 2016 India campaign that are not data-pack AOIs (centre lon, lat)
    "KA_Hutti_gold": (76.650, 16.200),
    "RJ_Zawar_zinc": (73.700, 24.350),
}
MINING_AOIS = ["MH_Chandrapur_coal", "MH_Surjagarh_Gadchiroli_iron", "MH_Nagpur_manganese", "JH_Jharia_coal",
               "CG_Korba_Gevra_coal", "OD_Joda_Barbil_iron", "KA_Bellary_Sandur_iron", "GA_Bicholim_iron", *EXTRA]


def box(aoi: str) -> list[float]:
    if aoi in EXTRA:
        lon, lat = EXTRA[aoi]
        return [lon - HALF, lat - HALF, lon + HALF, lat + HALF]
    return bbox(aoi)


def collection() -> str:
    import requests
    r = requests.get(f"{CMR}/collections.json", params={"keyword": KEYWORD, "page_size": 20}, timeout=60)
    r.raise_for_status()
    hits = [c for c in r.json()["feed"]["entry"] if "reflectance" in c["title"].lower() and "AVIRIS-NG" in c["title"]
            and "SHIFT" not in c["title"]]
    if not hits:
        sys.exit("AVIRIS-NG reflectance collection not found in CMR")
    print(f"collection: {hits[0]['title']} ({hits[0]['id']})")
    return hits[0]["id"]


def search(concept: str, aoi: str) -> list[dict]:
    import requests
    w, s, e, n = box(aoi)
    r = requests.get(f"{CMR}/granules.json", params={"collection_concept_id": concept,
                                                     "bounding_box": f"{w},{s},{e},{n}", "page_size": 200}, timeout=60)
    r.raise_for_status()
    out = []
    for g in r.json()["feed"]["entry"]:
        urls = [l["href"] for l in g.get("links", []) if l["href"].startswith("https://")
                and re.search(r"\.(tar\.gz|tgz|tar|zip|img|nc)$", l["href"])]
        m = re.search(r"ang(\d{8})t\d{6}", g["title"])
        out.append({"id": g["title"], "date": f"{m.group(1)[:4]}-{m.group(1)[4:6]}-{m.group(1)[6:]}" if m else "",
                    "urls": urls, "size_mb": float(g.get("granule_size") or 0)})
    return out


def session(user: str | None):
    import requests
    s = requests.Session()
    if os.environ.get("EARTHDATA_TOKEN"):
        s.headers["Authorization"] = f"Bearer {os.environ['EARTHDATA_TOKEN']}"
    elif user:
        s.auth = (user, getpass.getpass(f"Earthdata password for {user}: "))
    else:
        sys.exit("Set EARTHDATA_TOKEN or pass --user (free account: https://urs.earthdata.nasa.gov/users/new)")
    return s


def fetch(s, url: str, dest: Path) -> Path:
    if dest.exists():
        return dest
    with s.get(url, stream=True, timeout=900) as r:
        if r.status_code == 401:
            sys.exit("Earthdata refused the login (401): check the token/password and that ORNL DAAC is authorised.")
        r.raise_for_status()
        tmp = dest.with_suffix(dest.suffix + ".part")
        with open(tmp, "wb") as f:
            for chunk in r.iter_content(16 << 20):
                f.write(chunk)
        tmp.replace(dest)
    return dest


def unpack(path: Path, into: Path) -> Path | None:
    """Return the ENVI reflectance image (the file next to its .hdr) from a download."""
    if path.suffix in (".gz", ".tgz", ".tar"):
        with tarfile.open(path) as t:
            try:
                t.extractall(into, filter="data")
            except TypeError:                     # Python before 3.11.4 has no extraction filter
                t.extractall(into)
    elif path.suffix == ".zip":
        with zipfile.ZipFile(path) as z:
            z.extractall(into)
    elif path.suffix in (".img", ".nc"):
        return path
    imgs = [h.with_suffix("") for h in into.rglob("*.hdr") if re.search(r"(rfl|corr)", h.name, re.I)]
    imgs = [i if i.exists() else i.with_suffix(".img") for i in imgs]
    return next((i for i in imgs if i.exists()), None)


def clip(img: Path, aoi: str, out_dir: Path, gid: str, date: str) -> Path | None:
    import numpy as np
    import rasterio
    from rasterio.warp import transform_bounds
    from rasterio.windows import Window, from_bounds

    with rasterio.open(img) as src:
        w, s, e, n = transform_bounds("EPSG:4326", src.crs, *box(aoi))
        win = from_bounds(w, s, e, n, src.transform).round_offsets().round_lengths()
        try:
            win = win.intersection(Window(0, 0, src.width, src.height))
        except rasterio.errors.WindowError:
            return None
        data = src.read(window=win).astype(np.float32)
        tags = src.tags(ns="ENVI")
        meta = src.profile | {"driver": "GTiff", "dtype": "float32", "height": data.shape[1], "width": data.shape[2],
                              "transform": src.window_transform(win), "compress": "deflate", "tiled": True,
                              "interleave": "band", "nodata": -9999.0}
    nums = lambda k: [float(x) for x in re.findall(r"[-\d.]+", tags.get(k, ""))]
    out_dir.mkdir(parents=True, exist_ok=True)
    tif = out_dir / f"AVNG_{date}_{gid}.tif"
    with rasterio.open(tif, "w", **meta) as d:
        d.write(data)
        d.update_tags(source=gid, sensor="AVIRIS-NG", product="L2 surface reflectance")
    tif.with_suffix(".json").write_text(json.dumps({
        "flight_line": gid, "aoi": aoi, "date": date, "wavelength_nm": nums("wavelength"), "fwhm_nm": nums("fwhm"),
        "credit": "AVIRIS-NG, NASA JPL / ISRO SAC, ORNL DAAC"}, indent=1), encoding="utf-8")
    return tif


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("action", choices=["search", "download"])
    ap.add_argument("--aoi", action="append", help=f"AOI id (repeatable); default: {', '.join(MINING_AOIS)}")
    ap.add_argument("--max-per-aoi", type=int, default=1)
    ap.add_argument("--ids", nargs="+", help="flight lines to download (from aviris_ng_search.json)")
    ap.add_argument("--user")
    a = ap.parse_args()
    concept = collection()
    s = None
    for aoi in a.aoi or MINING_AOIS:
        if aoi not in AOIS and aoi not in EXTRA:
            print(f"{aoi}: unknown AOI, skipped")
            continue
        found = search(concept, aoi)
        d = OUT / aoi
        d.mkdir(parents=True, exist_ok=True)
        (d / "aviris_ng_search.json").write_text(json.dumps(found, indent=1), encoding="utf-8")
        print(f"{aoi}: {len(found)} AVIRIS-NG flight line(s)")
        for g in found:
            print(f"    {g['date']}  {g['size_mb'] / 1024:5.1f} GB  {g['id']}")
        if a.action != "download":
            continue
        pick = [g for g in found if any(i in g["id"] for i in a.ids)] if a.ids else found[:a.max_per_aoi]
        s = s or session(a.user)
        for g in pick:
            if not g["urls"]:
                print(f"  {g['id']}: no download link, skipped")
                continue
            raw = d / "raw" / g["id"]
            raw.mkdir(parents=True, exist_ok=True)
            print(f"  downloading {g['id']} ...")
            got = fetch(s, g["urls"][0], raw / Path(g["urls"][0]).name)
            img = unpack(got, raw)
            tif = clip(img, aoi, d, g["id"], g["date"]) if img else None
            print(f"    {'clipped: ' + tif.name if tif else 'no reflectance image over the AOI box'}")
            print(f"    raw download kept in {raw} (delete it by hand to free space)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
