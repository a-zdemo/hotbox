-- Contact verification is server-managed. Older installations may already
-- have this table. Preserve its records when adopting the migration.
CREATE TABLE IF NOT EXISTS verification_codes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  contact_type text NOT NULL CHECK (contact_type IN ('phone', 'email')),
  contact_value text NOT NULL,
  code varchar(6) NOT NULL CHECK (code ~ '^[0-9]{6}$'),
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  is_used boolean NOT NULL DEFAULT false
);

ALTER TABLE verification_codes ENABLE ROW LEVEL SECURITY;
CREATE INDEX IF NOT EXISTS verification_codes_pending
  ON verification_codes (user_id, contact_type, expires_at)
  WHERE is_used = false;
