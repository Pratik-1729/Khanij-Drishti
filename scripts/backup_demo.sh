#!/usr/bin/env bash
# Snapshot the demo state: PostGIS (all tables incl. cases and audit log) and MinIO (uploads, masks, notices,
# manifests, reports). Writes backups/<timestamp>/. Restore with ./scripts/restore_demo.sh backups/<timestamp>
set -euo pipefail
cd "$(dirname "$0")/.."
STAMP=$(date +%Y%m%d-%H%M%S)
DEST="backups/$STAMP"
mkdir -p "$DEST"
echo "==> Database"
docker compose exec -T db pg_dump -U khanij -d khanij -Fc -n public > "$DEST/db.dump"
echo "==> Object storage"
VOL=$(docker volume ls -q | grep -E '(^|_)khanijdrishti_miniodata$' | head -1)
docker run --rm -v "$VOL":/data:ro -v "$PWD/$DEST":/backup busybox:1.37 tar czf /backup/minio.tgz -C /data .
( cd "$DEST" && sha256sum db.dump minio.tgz > SHA256SUMS )
echo "Saved $DEST ($(du -sh "$DEST" | cut -f1))"
