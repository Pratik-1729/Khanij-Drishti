-- Phase 8 (L5): officer-entered status for EC conditions. Automatic checks are computed, not stored.
CREATE TABLE IF NOT EXISTS ec_checklist (
  lease_id      text NOT NULL,
  condition_id  text NOT NULL,
  status        text NOT NULL CHECK (status IN ('complied', 'not_complied', 'partly_complied', 'not_verified')),
  note          text,
  officer       text NOT NULL,
  updated_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (lease_id, condition_id)
);
