"""Asset/job persistence and per-object bearer capabilities for the unauthenticated POC."""
from __future__ import annotations

import hashlib
import json
import secrets
from typing import BinaryIO
from uuid import UUID, uuid4

from psycopg.types.json import Jsonb

from .config import ASSET_MAX_BYTES, ASSET_RETENTION_DAYS
from .db import cursor, one, rows
from .queueing import SUPPORTED_JOB_TYPES
from .storage import get_object, put_asset, put_derived_object, put_private_json, remove_object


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


def reset_failed_job_for_retry(job_id: UUID, token: str | None) -> str | None:
    """Atomically requeue a terminal failure when its bearer capability is valid."""
    with cursor() as cur:
        cur.execute("SELECT status, job_type, access_token_hash FROM processing_jobs WHERE job_id=%s FOR UPDATE",
                    (job_id,))
        record = cur.fetchone()
        if not record:
            return None
        if not _matches_token(token, record["access_token_hash"]):
            raise PermissionError("A valid job access token is required.")
        if record["status"] != "failed":
            raise ValueError(f"Only failed jobs can be retried (current status: {record['status']}).")
        if record["job_type"] not in SUPPORTED_JOB_TYPES:
            raise ValueError("This job type does not support worker retry.")
        cur.execute(
            """UPDATE processing_jobs SET status='queued', progress=5, attempt_count=0,
                 error_code=NULL, error_message=NULL, cancel_requested_at=NULL, execution_deadline_at=NULL,
                 result_summary=%s, started_at=now(), completed_at=NULL, last_heartbeat_at=NULL, updated_at=now()
               WHERE job_id=%s""",
            (Jsonb({"message": "Manually retried; waiting for a worker."}), job_id),
        )
        return record["job_type"]


def request_job_cancellation(job_id: UUID, token: str | None) -> str | None:
    """Cancel queued work immediately, or ask an active worker to stop at a safe boundary."""
    with cursor() as cur:
        cur.execute("SELECT status, access_token_hash FROM processing_jobs WHERE job_id=%s FOR UPDATE", (job_id,))
        record = cur.fetchone()
        if not record:
            return None
        if not _matches_token(token, record["access_token_hash"]):
            raise PermissionError("A valid job access token is required.")
        if record["status"] == "queued":
            cur.execute(
                """UPDATE processing_jobs SET status='cancelled', progress=100,
                     cancel_requested_at=now(), error_code='job_cancelled',
                     error_message='Cancelled by the requester.',
                     result_summary=%s, completed_at=now(), updated_at=now()
                   WHERE job_id=%s""",
                (Jsonb({"message": "Queued job cancelled before a worker claimed it."}), job_id),
            )
            return "cancelled"
        if record["status"] in {"validating", "processing"}:
            cur.execute(
                """UPDATE processing_jobs SET cancel_requested_at=COALESCE(cancel_requested_at,now()),
                     updated_at=now() WHERE job_id=%s""", (job_id,))
            return "cancel_requested"
        raise ValueError(f"Only queued or active jobs can be cancelled (current status: {record['status']}).")


def finish_job(job_id: UUID, status: str, progress: int, result: dict | None = None,
               error_code: str | None = None, error_message: str | None = None) -> None:
    with cursor() as cur:
        cur.execute(
            """UPDATE processing_jobs SET status=%s, progress=%s, result_summary=%s,
                 error_code=%s, error_message=%s, updated_at=now(),
                 completed_at=CASE WHEN %s IN ('complete','rejected','failed','cancelled') THEN now() ELSE NULL END
               WHERE job_id=%s""",
            (status, progress, Jsonb(result or {}), error_code, error_message, status, job_id),
        )


def get_job_source_objects(job_id: UUID) -> dict[str, str]:
    return {item["role"]: item["object_key"] for item in rows(
        """SELECT ja.role, a.object_key FROM job_assets ja
           JOIN assets a USING (asset_id)
           WHERE ja.job_id=%s AND a.deleted_at IS NULL AND ja.role NOT LIKE 'output:%%'
           ORDER BY ja.ordinal""", (job_id,))}


def get_job_source_metadata(job_id: UUID) -> dict[str, dict]:
    """Lineage for each source role: asset id, original filename, SHA-256 and acquisition date."""
    return {item["role"]: {"asset_id": str(item["asset_id"]), "filename": item["original_filename"],
                           "sha256": item["sha256"],
                           "acquired": item["acquisition_date"].isoformat() if item["acquisition_date"] else None}
            for item in rows(
                """SELECT ja.role, a.asset_id, a.original_filename, a.sha256, a.acquisition_date
                   FROM job_assets ja JOIN assets a USING (asset_id)
                   WHERE ja.job_id=%s AND a.deleted_at IS NULL AND ja.role NOT LIKE 'output:%%'
                   ORDER BY ja.ordinal""", (job_id,))}


def store_derived_asset(job_id: UUID, role: str, filename: str, payload: bytes, media_type: str,
                        metadata: dict | None = None) -> dict:
    """Store a job output as a private asset linked to the job (role `output:<name>`).

    The asset reuses the job's capability, so the job token opens it through /assets/{id}/content.
    Re-running the same job replaces its earlier output for that role (retries stay idempotent)."""
    object_key = f"derived/{job_id}/{filename}"
    sha256 = put_derived_object(object_key, payload, media_type)
    metadata = metadata or {}
    with cursor() as cur:
        cur.execute("""SELECT a.asset_id FROM job_assets ja JOIN assets a USING (asset_id)
                       WHERE ja.job_id=%s AND ja.role=%s""", (job_id, role))
        old = cur.fetchone()
        if old:
            cur.execute("DELETE FROM job_assets WHERE job_id=%s AND role=%s", (job_id, role))
            cur.execute("DELETE FROM assets WHERE asset_id=%s", (old["asset_id"],))
        asset_id = uuid4()
        cur.execute(
            """INSERT INTO assets (asset_id, object_key, original_filename, media_type, asset_type, size_bytes,
                 sha256, status, aoi_id, crs, metadata, access_token_hash, retention_expires_at)
               SELECT %s,%s,%s,%s,'other',%s,%s,'validated',%s,%s,%s, access_token_hash,
                      now() + (%s * interval '1 day')
               FROM processing_jobs WHERE job_id=%s""",
            (asset_id, object_key, filename, media_type, len(payload), sha256, metadata.get("aoi_id"),
             metadata.get("crs"), Jsonb(metadata), ASSET_RETENTION_DAYS, job_id))
        cur.execute("SELECT coalesce(max(ordinal), -1) + 1 AS n FROM job_assets WHERE job_id=%s", (job_id,))
        cur.execute("INSERT INTO job_assets (job_id, asset_id, role, ordinal) VALUES (%s,%s,%s,%s)",
                    (job_id, asset_id, role, cur.fetchone()["n"]))
    return {"asset_id": str(asset_id), "filename": filename, "media_type": media_type,
            "size_bytes": len(payload), "sha256": sha256, "url": f"/assets/{asset_id}/content"}


def store_job_result(job_id: UUID, result: dict) -> None:
    object_key = f"derived/{job_id}/terrain-result.json"
    payload = json.dumps(result, separators=(",", ":"), allow_nan=False).encode("utf-8")
    put_private_json(object_key, payload)
    with cursor() as cur:
        cur.execute(
            """INSERT INTO job_results (job_id, object_key, content_type, retention_expires_at)
               VALUES (%s,%s,'application/json',now() + (%s * interval '1 day'))
               ON CONFLICT (job_id) DO UPDATE SET object_key=EXCLUDED.object_key,
                 content_type=EXCLUDED.content_type, created_at=now(),
                 retention_expires_at=EXCLUDED.retention_expires_at""",
            (job_id, object_key, ASSET_RETENTION_DAYS))


def get_job_result(job_id: UUID, token: str | None) -> dict | None:
    record = one("SELECT access_token_hash, status FROM processing_jobs WHERE job_id=%s", (job_id,))
    if not record:
        return None
    if not _matches_token(token, record["access_token_hash"]):
        raise PermissionError("A valid job access token is required.")
    if record["status"] != "complete":
        return None
    result = one("SELECT object_key FROM job_results WHERE job_id=%s", (job_id,))
    if not result:
        return None
    body = get_object(result["object_key"])
    try:
        return json.loads(body.read())
    finally:
        body.close()
        body.release_conn()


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
        "cancel_requested": record["cancel_requested_at"] is not None,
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
    expired_results = rows(
        """SELECT job_id, object_key FROM job_results
           WHERE retention_expires_at <= now()
           ORDER BY retention_expires_at LIMIT %s""", (limit,))
    for record in expired_results:
        try:
            remove_object(record["object_key"])
            with cursor() as cur:
                cur.execute("DELETE FROM job_results WHERE job_id=%s", (record["job_id"],))
            deleted += 1
        except Exception:
            failed += 1
    return {"checked": len(expired) + len(expired_results), "deleted": deleted, "failed": failed}


def store_lease_dem(stream: BinaryIO, filename: str | None, lease_id: str, aoi_id: str | None,
                    survey_date: str, uploaded_by: str, raster: dict, vertical_datum: str | None = None) -> dict:
    """Keep a survey DEM for one lease. No retention expiry: it can back a case fact."""
    stored = put_asset(stream, filename, "image/tiff", ASSET_MAX_BYTES)
    metadata = {"lease_id": lease_id, "source": "survey", "uploaded_by": uploaded_by, **raster}
    try:
        with cursor() as cur:
            cur.execute(
                """INSERT INTO assets (asset_id, object_key, original_filename, media_type, asset_type,
                     size_bytes, sha256, status, aoi_id, acquisition_date, crs, vertical_datum, metadata,
                     access_token_hash)
                   VALUES (%s,%s,%s,%s,'dem',%s,%s,'validated',%s,%s,%s,%s,%s,%s)""",
                (stored["asset_id"], stored["object_key"], stored["filename"], stored["media_type"],
                 stored["size_bytes"], stored["sha256"], aoi_id, survey_date, raster.get("crs"), vertical_datum,
                 Jsonb(metadata), _token_hash(secrets.token_urlsafe(32))),
            )
    except Exception:
        try:
            remove_object(stored["object_key"])
        except Exception:
            pass
        raise
    return {"asset_id": str(stored["asset_id"]), "filename": stored["filename"],
            "size_bytes": stored["size_bytes"], "sha256": stored["sha256"]}


def delete_lease_dem(lease_id: str, asset_id: UUID) -> bool:
    record = one("""SELECT * FROM assets WHERE asset_id=%s AND deleted_at IS NULL
                    AND metadata->>'lease_id'=%s AND metadata->>'source'='survey'""", (asset_id, lease_id))
    if not record:
        return False
    soft_delete_asset(record)
    return True
