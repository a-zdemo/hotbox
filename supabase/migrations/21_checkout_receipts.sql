CREATE TABLE payment_intents (
  reference varchar(100) PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id),
  amount_kobo bigint NOT NULL CHECK (amount_kobo BETWEEN 1 AND 9999999999),
  currency text NOT NULL DEFAULT 'NGN' CHECK (currency = 'NGN'),
  purpose text NOT NULL CHECK (purpose IN ('wallet','booking','activateDigitalBox',
    'renewDigitalBox','requestGroundTruth','riderRegistrationFee')),
  draft jsonb,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','credited','completed')),
  credit_id uuid UNIQUE REFERENCES transactions(id),
  receipt jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  credited_at timestamptz, completed_at timestamptz,
  CHECK ((status = 'pending') = (credit_id IS NULL))
);
ALTER TABLE payment_intents ENABLE ROW LEVEL SECURITY;
CREATE INDEX payment_intents_account ON payment_intents(user_id, created_at DESC);

-- Preserve the deployment's existing transaction types while adding wallet credits.
DO $$
DECLARE existing text;
BEGIN
  SELECT pg_get_expr(conbin, conrelid) INTO existing FROM pg_constraint
    WHERE conrelid = 'transactions'::regclass AND conname = 'transactions_transaction_type_check';
  IF existing IS NOT NULL AND position('WALLET_TOPUP' IN existing) = 0 THEN
    ALTER TABLE transactions DROP CONSTRAINT transactions_transaction_type_check;
    EXECUTE format('ALTER TABLE transactions ADD CONSTRAINT transactions_transaction_type_check CHECK ((%s) OR transaction_type = %L)', existing, 'WALLET_TOPUP');
  END IF;
END $$;

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS postcode varchar(20),
  ADD COLUMN IF NOT EXISTS is_phone_verified boolean DEFAULT false,
  ADD COLUMN IF NOT EXISTS is_email_verified boolean DEFAULT false,
  ADD COLUMN IF NOT EXISTS notification_preferences jsonb DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS privacy_settings jsonb DEFAULT '{}';
ALTER TABLE postcode_cache
  ADD COLUMN IF NOT EXISTS ndaps_code varchar(20),
  ADD COLUMN IF NOT EXISTS legacy_code varchar(20),
  ADD COLUMN IF NOT EXISTS zone text;
