from pathlib import Path

from .db import cursor

MIGRATIONS_DIR = Path(__file__).parent / "migrations"


def apply_migrations() -> None:
    """Apply checked-in, forward-only SQL migrations without touching seeded tables."""
    with cursor() as cur:
        cur.execute("""
            CREATE TABLE IF NOT EXISTS schema_migrations (
              version text PRIMARY KEY,
              applied_at timestamptz NOT NULL DEFAULT now()
            )
        """)
        cur.execute("SELECT version FROM schema_migrations")
        applied = {row["version"] for row in cur.fetchall()}
        for path in sorted(MIGRATIONS_DIR.glob("[0-9]*.sql")):
            version = path.name
            if version in applied:
                continue
            cur.execute(path.read_text(encoding="utf-8"))
            cur.execute("INSERT INTO schema_migrations (version) VALUES (%s)", (version,))
