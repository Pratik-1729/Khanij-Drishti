-- Phase 7 (L6): halt recommendations, enforcement cases, facts, documents and an audit trail.
-- Additive: the seed loader never drops these tables. (The older seeded `cases` table is unrelated.)

CREATE TABLE IF NOT EXISTS audit_log (
  event_id    bigserial PRIMARY KEY,
  at          timestamptz NOT NULL DEFAULT now(),
  actor       text NOT NULL,
  entity      text NOT NULL,
  entity_id   text NOT NULL,
  action      text NOT NULL,
  detail      jsonb NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS audit_log_entity_idx ON audit_log (entity, entity_id, at);

CREATE TABLE IF NOT EXISTS halt_recommendations (
  rec_id       uuid PRIMARY KEY,
  lease_id     text NOT NULL,
  status       text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  basis        text[] NOT NULL,
  risk         jsonb NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  decided_at   timestamptz,
  decided_by   text,
  reason       text,
  case_id      text
);
CREATE UNIQUE INDEX IF NOT EXISTS halt_one_pending_per_lease ON halt_recommendations (lease_id) WHERE status = 'pending';

CREATE SEQUENCE IF NOT EXISTS enforcement_case_seq;
CREATE TABLE IF NOT EXISTS enforcement_cases (
  case_id          text PRIMARY KEY,
  lease_id         text NOT NULL,
  status           text NOT NULL DEFAULT 'open'
    CHECK (status IN ('open', 'notice_drafted', 'notice_approved', 'closed')),
  period_start     text NOT NULL,
  period_end       text NOT NULL,
  origin           jsonb NOT NULL DEFAULT '{}'::jsonb,
  lease            jsonb NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  created_by       text NOT NULL,
  manifest_key     text NOT NULL,
  manifest_sha256  char(64) NOT NULL
);

CREATE TABLE IF NOT EXISTS case_facts (
  case_id       text NOT NULL REFERENCES enforcement_cases(case_id) ON DELETE CASCADE,
  fact_id       text NOT NULL,
  kind          text NOT NULL,
  statement_en  text NOT NULL,
  statement_mr  text NOT NULL,
  data          jsonb NOT NULL DEFAULT '{}'::jsonb,
  sources       text[] NOT NULL DEFAULT '{}',
  status        text NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed', 'approved', 'rejected')),
  reviewed_by   text,
  reviewed_at   timestamptz,
  PRIMARY KEY (case_id, fact_id)
);

CREATE TABLE IF NOT EXISTS case_documents (
  doc_id       uuid PRIMARY KEY,
  case_id      text NOT NULL REFERENCES enforcement_cases(case_id) ON DELETE CASCADE,
  kind         text NOT NULL CHECK (kind IN ('show_cause_notice', 'halt_order')),
  lang         text NOT NULL CHECK (lang IN ('en', 'mr')),
  status       text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'approved', 'superseded')),
  object_key   text NOT NULL,
  sha256       char(64) NOT NULL,
  fact_ids     text[] NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  created_by   text NOT NULL,
  approved_at  timestamptz,
  approved_by  text
);
CREATE INDEX IF NOT EXISTS case_documents_case_idx ON case_documents (case_id, created_at);
