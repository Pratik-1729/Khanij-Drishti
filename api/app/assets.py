"""Asset/job persistence and per-object bearer capabilities for the unauthenticated POC."""
from __future__ import annotations

import hashlib
import secrets
from typing import BinaryIO
from uuid import UUID, uuid4

from psycopg.types.json import Jsonb

from .config import ASSET_MAX_BYTES, ASSET_RETENTION_DAYS
from .db import cursor, one, rows
from .storage import put_asset, remove_object


def _token_hash(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def _matches_token(candidate: str | None, expected_hash: str) -> bool:
    if not candidate:
        return False
    return secrets.compare_digest(_token_hash(candidate), expected_hash.strip())


def create_job(job_type: str, parameters: dict | None = None) -> tuple[UUID, str]:
    job_id, token = uuid4(), secrets.token_urlsafe(32)
    with cursor() as cur:
        cur.execute(
            """INSERT INTO processing_jobs (job_id, job_type, status, progress, parameters,
                 access_token_hash, started_at)
               VALUES (%s, %s, 'uploading', 5, %s, %s, now())""",
            (job_id, job_type, Jsonb(parameters or {}), _token_hash(token)),
        )
    return job_id, token


def store_asset_for_job(
    job_id: UUID,
    role: str,
    ordinal: int,
    stream: BinaryIO,
    filename: str | None,
    asset_type: str,
    metadata: dict | None = None,
) -> dict:
    stored = put_asset(stream, filename, "image/tiff", ASSET_MAX_BYTES)
    token = secrets.token_urlsafe(32)
    metadata = metadata or {}
    acquisition_date = metadata.get("acquisition_date")
    with cursor() as cur:
        try:
            cur.execute(
                """INSERT INTO assets (asset_id, object_key, original_filename, media_type, asset_type,
                     size_bytes, sha256, status, aoi_id, acquisition_date, crs, vertical_units,
                     vertical_datum, metadata, access_token_hash, retention_expires_at)
                   VALUES (%s,%s,%s,%s,%s,%s,%s,'uploaded',%s,%s,%s,%s,%s,%s,%s,
                     now() + (%s * interval '1 day'))""",
                (stored["asset_id"], stored["object_key"], stored["filename"], stored["media_type"],
                 asset_type, stored["size_bytes"], stored["sha256"], metadata.get("aoi_id"),
                 acquisition_date, metadata.get("crs"), metadata.get("vertical_units"),
                 metadata.get("vertical_datum"), Jsonb(metadata), _token_hash(token), ASSET_RETENTION_DAYS),
            )
            cur.execute(
                "INSERT INTO job_assets (job_id, asset_id, role, ordinal) VALUES (%s,%s,%s,%s)",
                (job_id, stored["asset_id"], role, ordinal),
            )
        except Exception:
            try:
                remove_object(stored["object_key"])
            except Exception:
                pass
            raise
    return {
        "asset_id": str(stored["asset_id"]),
        "filename": stored["filename"],
        "media_type": stored["media_type"],
        "size_bytes": stored["size_bytes"],
        "sha256": stored["sha256"],
        "status": "uploaded",
        "access_token": token,
    }


def finish_job(job_id: UUID, status: str, progress: int, result: dict | None = None,
               error_code: str | None = None, error_message: str | None = None) -> None:
    with cursor() as cur:
        cur.execute(
            """UPDATE processing_jobs SET status=%s, progress=%s, result_summary=%s,
                 error_code=%s, error_message=%s, updated_at=now(),
                 completed_at=CASE WHEN %s IN ('complete','rejected','failed') THEN now() ELSE NULL END
               WHERE job_id=%s""",
            (status, progress, Jsonb(result or {}), error_code, error_message, status, job_id),
        )


def update_job_asset_status(job_id: UUID, status: str) -> None:
    with cursor() as cur:
        cur.execute(
            """UPDATE assets SET status=%s, updated_at=now()
               WHERE asset_id IN (SELECT asset_id FROM job_assets WHERE job_id=%s)""",
            (status, job_id),
        )


def purge_job_assets(job_id: UUID) -> None:
    """Compensate for a partial multi-file upload; retain tombstones, never orphan objects."""
    stored = rows("SELECT asset_id, object_key FROM assets WHERE asset_id IN "
                  "(SELECT asset_id FROM job_assets WHERE job_id=%s) AND deleted_at IS NULL", (job_id,))
    removed_ids = []
    for item in stored:
        remove_object(item["object_key"])
        removed_ids.append(item["asset_id"])
    if removed_ids:
        with cursor() as cur:
            cur.execute("""UPDATE assets SET status='deleted', deleted_at=now(), updated_at=now()
                           WHERE asset_id = ANY(%s)""", (removed_ids,))


def get_job(job_id: UUID, token: str | None) -> dict | None:
    record = one("SELECT * FROM processing_jobs WHERE job_id=%s", (job_id,))
    if not record:
        return None
    if not _matches_token(token, record["access_token_hash"]):
        raise PermissionError("A valid job access token is required.")
    assets = []
    for item in rows(
        """SELECT a.asset_id, a.original_filename, a.asset_type, a.size_bytes, a.sha256, a.status,
                  ja.role, ja.ordinal
           FROM job_assets ja JOIN assets a USING (asset_id) WHERE ja.job_id=%s ORDER BY ja.ordinal""",
        (job_id,),
    ):
        assets.append({**item, "asset_id": str(item["asset_id"]), "sha256": item["sha256"].strip()})
    return {
        "job_id": str(record["job_id"]), "job_type": record["job_type"], "status": record["status"],
        "progress": record["progress"], "parameters": record["parameters"],
        "result_summary": record["result_summary"], "error_code": record["error_code"],
        "error_message": record["error_message"], "created_at": record["created_at"],
        "updated_at": record["updated_at"], "assets": assets,
        "attempt_count": record["attempt_count"], "max_attempts": record["max_attempts"],
        "worker_name": record["worker_name"], "last_heartbeat_at": record["last_heartbeat_at"],
    }


def get_asset(asset_id: UUID, token: str | None) -> dict | None:
    record = one("SELECT * FROM assets WHERE asset_id=%s", (asset_id,))
    if not record:
        return None
    if not _matches_token(token, record["access_token_hash"]):
        raise PermissionError("A valid asset access token is required.")
    return record


def public_asset(record: dict) -> dict:
    return {
        "asset_id": str(record["asset_id"]), "filename": record["original_filename"],
        "media_type": record["media_type"], "asset_type": record["asset_type"],
        "size_bytes": record["size_bytes"], "sha256": record["sha256"].strip(),
        "status": record["status"], "aoi_id": record["aoi_id"],
        "acquisition_date": record["acquisition_date"], "crs": record["crs"],
        "vertical_units": record["vertical_units"], "vertical_datum": record["vertical_datum"],
        "metadata": record["metadata"], "retention_expires_at": record["retention_expires_at"],
        "created_at": record["created_at"],
    }


def soft_delete_asset(record: dict) -> None:
    remove_object(record["object_key"])
    with cursor() as cur:
        cur.execute("""UPDATE assets SET status='deleted', deleted_at=now(), updated_at=now()
                       WHERE asset_id=%s AND deleted_at IS NULL""", (record["asset_id"],))


def cleanup_expired_assets(limit: int = 200) -> dict:
    """Best-effort, repeatable retention sweep; schedule explicitly at the deployment layer."""
    expired = rows(
        """SELECT asset_id, object_key FROM assets
           WHERE deleted_at IS NULL AND status <> 'deleted'
             AND retention_expires_at IS NOT NULL AND retention_expires_at <= now()
           ORDER BY retention_expires_at LIMIT %s""",
        (limit,),
    )
    deleted, failed = 0, 0
    for record in expired:
        try:
            remove_object(record["object_key"])
            with cursor() as cur:
                cur.execute("""UPDATE assets SET status='deleted', deleted_at=now(), updated_at=now()
                               WHERE asset_id=%s AND deleted_at IS NULL""", (record["asset_id"],))
            deleted += 1
        except Exception:
            failed += 1
    return {"checked": len(expired), "deleted": deleted, "failed": failed}
