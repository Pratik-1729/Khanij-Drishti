-- Phase 5: completed change.detect runs and their candidate polygons, for the lease boundary audit.
-- Additive: the seed loader (app.load) never drops these tables.
CREATE EXTENSION IF NOT EXISTS postgis;

CREATE TABLE IF NOT EXISTS change_runs (
  job_id            uuid PRIMARY KEY REFERENCES processing_jobs(job_id) ON DELETE CASCADE,
  aoi_id            text NOT NULL,
  before_date       date,
  after_date        date,
  method            text NOT NULL,
  method_version    integer NOT NULL,
  contract_version  text NOT NULL,
  candidate_count   integer NOT NULL,
  completed_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS change_runs_aoi_idx ON change_runs (aoi_id, completed_at DESC);

CREATE TABLE IF NOT EXISTS change_candidates (
  job_id         uuid NOT NULL REFERENCES change_runs(job_id) ON DELETE CASCADE,
  candidate_id   text NOT NULL,
  aoi_id         text NOT NULL,
  area_m2        numeric NOT NULL,
  mean_dbsi      numeric,
  mean_dndvi     numeric,
  change_score   numeric,
  confidence     numeric,
  review_status  text NOT NULL DEFAULT 'needs_review'
    CHECK (review_status IN ('needs_review', 'accepted', 'rejected', 'edited')),
  simulated      boolean NOT NULL DEFAULT false,
  geom           geometry(MultiPolygon, 4326) NOT NULL,
  PRIMARY KEY (job_id, candidate_id)
);
CREATE INDEX IF NOT EXISTS change_candidates_geom_idx ON change_candidates USING gist (geom);
