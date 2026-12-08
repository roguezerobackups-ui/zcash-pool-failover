-- Live migration for DBs created with the first schema (Orin, 2026-12-08).
ALTER TABLE portal.mining_accounts ALTER COLUMN user_id DROP NOT NULL;
ALTER TABLE portal.mining_accounts ADD COLUMN IF NOT EXISTS client_name TEXT;
ALTER TABLE portal.mining_accounts ADD COLUMN IF NOT EXISTS plan TEXT;
ALTER TABLE portal.units ADD COLUMN IF NOT EXISTS site TEXT;
ALTER TABLE portal.units ADD COLUMN IF NOT EXISTS serial TEXT;
ALTER TABLE portal.invites ADD COLUMN IF NOT EXISTS account_id INTEGER;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='units_account_id_worker_key') THEN ALTER TABLE portal.units ADD CONSTRAINT units_account_id_worker_key UNIQUE (account_id, worker); END IF; END $$;
