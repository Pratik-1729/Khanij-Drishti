ALTER TABLE processing_jobs
  ADD COLUMN IF NOT EXISTS cancel_requested_at timestamptz;

ALTER TABLE processing_jobs
  DROP CONSTRAINT IF EXISTS processing_jobs_status_check;

ALTER TABLE processing_jobs
  ADD CONSTRAINT processing_jobs_status_check
  CHECK (status IN ('created', 'uploading', 'queued', 'validating', 'processing',
                    'review_required', 'complete', 'rejected', 'failed', 'cancelled'));
