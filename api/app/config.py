import os
from pathlib import Path

DATABASE_URL = os.environ.get("DATABASE_URL", "postgresql://khanij:khanij@localhost:5432/khanij")
# Root of the data pack inside the container (same layout as Z:\Data for hackathon).
DATA_DIR = Path(os.environ.get("DATA_DIR", "/data"))
SYNTH_DIR = DATA_DIR / "11_synthetic_records"
APP_DATA_DIR = DATA_DIR / "14_app_data"

# Object storage is internal to the Compose network. Never expose these credentials to Vite.
MINIO_ENDPOINT = os.environ.get("MINIO_ENDPOINT", "localhost:9000")
MINIO_ACCESS_KEY = os.environ.get("MINIO_ACCESS_KEY", "kd_dev_access")
MINIO_SECRET_KEY = os.environ.get("MINIO_SECRET_KEY", "kd_dev_secret_change_me")
MINIO_BUCKET = os.environ.get("MINIO_BUCKET", "khanij-assets")
MINIO_SECURE = os.environ.get("MINIO_SECURE", "false").strip().lower() == "true"
ASSET_MAX_BYTES = int(os.environ.get("ASSET_MAX_BYTES", str(100 * 1024 * 1024)))
ASSET_RETENTION_DAYS = int(os.environ.get("ASSET_RETENTION_DAYS", "365"))
RABBITMQ_URL = os.environ.get("RABBITMQ_URL", "amqp://kd_worker:change-this-local-rabbit-secret@localhost:5672/%2F")
