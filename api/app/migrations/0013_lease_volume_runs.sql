-- Saved lease volume results, so a lease and DEM pair is measured once and reused.
CREATE TABLE IF NOT EXISTS lease_volume_runs (
  run_id          uuid PRIMARY KEY,
  lease_id        text NOT NULL,
  before_dem      text NOT NULL,
  after_dem       text NOT NULL,
  min_change_key  double precision NOT NULL DEFAULT -1,  -- -1 = default threshold (2 sigma)
  volume_version  text NOT NULL,
  object_key      text NOT NULL,
  sha256          text NOT NULL,
  summary         jsonb NOT NULL,
  measured_by     text,
  measured_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (lease_id, before_dem, after_dem, min_change_key, volume_version)
);
CREATE INDEX IF NOT EXISTS lease_volume_runs_lease ON lease_volume_runs (lease_id, measured_at DESC);
