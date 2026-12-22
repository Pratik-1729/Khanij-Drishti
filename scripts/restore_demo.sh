#!/usr/bin/env bash
# Restore a snapshot made by backup_demo.sh. This REPLACES the current database and object storage.
#   ./scripts/restore_demo.sh backups/20261221-190000
set -euo pipefail
cd "$(dirname "$0")/.."
SRC=${1:?usage: restore_demo.sh backups/<timestamp>}
[ -f "$SRC/db.dump" ] && [ -f "$SRC/minio.tgz" ] || { echo "$SRC does not hold db.dump and minio.tgz"; exit 1; }
( cd "$SRC" && sha256sum -c SHA256SUMS ) || { echo "Checksum mismatch: refusing to restore."; exit 1; }
read -r -p "Replace the current demo database and object storage with $SRC? [y/N] " ok
[ "$ok" = y ] || [ "$ok" = Y ] || { echo "Cancelled."; exit 0; }

docker compose stop api worker minio
echo "==> Database"
# --clean drops each table before recreating it; PostGIS itself stays installed.
docker compose exec -T db pg_restore -U khanij -d khanij --clean --if-exists --no-owner -n public < "$SRC/db.dump" \
  || echo "pg_restore reported warnings (usually harmless 'does not exist' notices); check /health below."
echo "==> Object storage"
VOL=$(docker volume ls -q | grep -E '(^|_)khanijdrishti_miniodata$' | head -1)
docker run --rm -v "$VOL":/data -v "$PWD/$SRC":/backup:ro busybox:1.37 \
  sh -c 'find /data -mindepth 1 -delete && tar xzf /backup/minio.tgz -C /data && chown -R 65532:65532 /data'
docker compose up -d minio api worker
echo "Restored from $SRC. Check: curl -s localhost:8000/health"
