"""Manually sweep expired source objects: `python -m app.cleanup_assets`."""
from . import assets
from .db import pool
from .storage import ensure_bucket


def main() -> None:
    pool.open(wait=True, timeout=30)
    try:
        ensure_bucket()
        print(assets.cleanup_expired_assets())
    finally:
        pool.close()


if __name__ == "__main__":
    main()
