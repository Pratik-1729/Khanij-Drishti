import os
from pathlib import Path

DATABASE_URL = os.environ.get("DATABASE_URL", "postgresql://khanij:khanij@localhost:5432/khanij")
# Root of the data pack inside the container (same layout as Z:\Data for hackathon).
DATA_DIR = Path(os.environ.get("DATA_DIR", "/data"))
SYNTH_DIR = DATA_DIR / "11_synthetic_records"
APP_DATA_DIR = DATA_DIR / "14_app_data"
