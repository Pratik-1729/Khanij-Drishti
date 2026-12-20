ALTER TABLE processing_jobs
  ADD COLUMN IF NOT EXISTS execution_deadline_at timestamptz;
