-- Developer Block A: officer review of change candidates (accept / reject from the review screen).
ALTER TABLE change_candidates ADD COLUMN IF NOT EXISTS reviewed_by text;
ALTER TABLE change_candidates ADD COLUMN IF NOT EXISTS reviewed_at timestamptz;
ALTER TABLE change_candidates ADD COLUMN IF NOT EXISTS review_note text;
