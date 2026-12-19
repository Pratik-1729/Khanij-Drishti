#!/usr/bin/env bash
# Reload every table from ./data (run before each rehearsal, or after the AI Engineer drops new files).
docker compose exec api python -m app.load
