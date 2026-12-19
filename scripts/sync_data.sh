#!/usr/bin/env bash
# Same as sync_data.ps1, for WSL. Mount the share once first:
#   sudo mkdir -p /mnt/z && sudo mount -t drvfs Z: /mnt/z
set -euo pipefail
SRC="${1:-/mnt/z/Data for hackathon}"
DEST="$(cd "$(dirname "$0")/.." && pwd)/data"
mkdir -p "$DEST"
[ -d "$SRC" ] || { echo "Source not found: $SRC"; exit 1; }
for sub in 11_synthetic_records 14_app_data; do
  [ -d "$SRC/$sub" ] && rsync -a "$SRC/$sub/" "$DEST/$sub/" && echo "  synced $sub" || echo "  (skip $sub)"
done
for sub in 05_sentinel2 06_sentinel1_sar 09_derived_products; do
  [ -d "$SRC/$sub" ] && rsync -a --include='*/' --include='*.png' --exclude='*' --prune-empty-dirs \
    "$SRC/$sub/" "$DEST/$sub/" && echo "  synced $sub (PNG only)"
done
for d in "$SRC/05_sentinel2"/*/; do
  name=$(basename "$d"); mkdir -p "$DEST/05_sentinel2/$name"
  (cd "$d" && ls *.tif 2>/dev/null) > "$DEST/05_sentinel2/$name/scenes.txt" || true
done
echo "  wrote scene lists"
echo "Done. Then run scripts/reset_demo.sh (or 'docker compose up' on first start)."
