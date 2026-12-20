CREATE TABLE IF NOT EXISTS job_results (
  job_id uuid PRIMARY KEY REFERENCES processing_jobs(job_id) ON DELETE CASCADE,
  object_key text NOT NULL,
  content_type text NOT NULL DEFAULT 'application/json',
  created_at timestamptz NOT NULL DEFAULT now(),
  retention_expires_at timestamptz NOT NULL
);
