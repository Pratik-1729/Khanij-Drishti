CREATE TABLE assets (
  asset_id uuid PRIMARY KEY,
  object_key text NOT NULL UNIQUE,
  original_filename text NOT NULL,
  media_type text NOT NULL,
  asset_type text NOT NULL CHECK (asset_type IN ('dem', 'dsm', 'imagery', 'other')),
  size_bytes bigint NOT NULL CHECK (size_bytes >= 0),
  sha256 char(64) NOT NULL,
  status text NOT NULL DEFAULT 'uploaded'
    CHECK (status IN ('uploaded', 'validated', 'rejected', 'deleted')),
  aoi_id text,
  acquisition_date date,
  crs text,
  vertical_units text,
  vertical_datum text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  access_token_hash char(64) NOT NULL,
  retention_expires_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);

CREATE INDEX assets_created_at_idx ON assets (created_at DESC);
CREATE INDEX assets_status_idx ON assets (status) WHERE deleted_at IS NULL;
CREATE INDEX assets_aoi_idx ON assets (aoi_id) WHERE aoi_id IS NOT NULL;

CREATE TABLE processing_jobs (
  job_id uuid PRIMARY KEY,
  job_type text NOT NULL,
  status text NOT NULL DEFAULT 'created'
    CHECK (status IN ('created', 'uploading', 'queued', 'validating', 'processing', 'review_required', 'complete', 'rejected', 'failed')),
  progress smallint NOT NULL DEFAULT 0 CHECK (progress BETWEEN 0 AND 100),
  parameters jsonb NOT NULL DEFAULT '{}'::jsonb,
  result_summary jsonb NOT NULL DEFAULT '{}'::jsonb,
  error_code text,
  error_message text,
  access_token_hash char(64) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz,
  completed_at timestamptz
);

CREATE INDEX processing_jobs_status_idx ON processing_jobs (status, updated_at DESC);
CREATE INDEX processing_jobs_created_at_idx ON processing_jobs (created_at DESC);

CREATE TABLE job_assets (
  job_id uuid NOT NULL REFERENCES processing_jobs(job_id) ON DELETE CASCADE,
  asset_id uuid NOT NULL REFERENCES assets(asset_id),
  role text NOT NULL,
  ordinal smallint NOT NULL DEFAULT 0,
  PRIMARY KEY (job_id, role, ordinal),
  UNIQUE (job_id, asset_id)
);
CREATE INDEX job_assets_asset_id_idx ON job_assets (asset_id);
