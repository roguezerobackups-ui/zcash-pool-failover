-- Rogue pool portal schema (lives in the miningcore database, schema "portal").
CREATE SCHEMA IF NOT EXISTS portal;
CREATE TABLE IF NOT EXISTS portal.users (
  id SERIAL PRIMARY KEY, email TEXT UNIQUE NOT NULL, password_hash TEXT,
  role TEXT NOT NULL DEFAULT 'client' CHECK (role IN ('owner','admin','managed','client')),
  fee_bps INTEGER NOT NULL CHECK (fee_bps >= 0 AND fee_bps <= 2000), invite_id INTEGER,
  alert_email BOOLEAN NOT NULL DEFAULT TRUE, active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now());
-- Mining (sub-)accounts: stratum login is <name>.<worker>. Fee is locked per account.
CREATE TABLE IF NOT EXISTS portal.mining_accounts (
  id SERIAL PRIMARY KEY, user_id INTEGER REFERENCES portal.users(id), name TEXT UNIQUE NOT NULL,
  client_name TEXT, plan TEXT,  -- plan: Management / Insurance / - (fee mapping editable by admins)
  payout_address TEXT, payout_frequency TEXT NOT NULL DEFAULT 'daily' CHECK (payout_frequency IN ('daily','twice')),
  fee_bps INTEGER NOT NULL CHECK (fee_bps >= 0 AND fee_bps <= 2000), wallet_changed_at TIMESTAMPTZ,
  active BOOLEAN NOT NULL DEFAULT TRUE, created_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS portal.units (
  id SERIAL PRIMARY KEY, account_id INTEGER NOT NULL REFERENCES portal.mining_accounts(id),
  worker TEXT NOT NULL, model TEXT, label TEXT, site TEXT, serial TEXT, hosted BOOLEAN NOT NULL DEFAULT TRUE, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), UNIQUE (account_id, worker));
CREATE TABLE IF NOT EXISTS portal.sessions (token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL, csrf TEXT NOT NULL, expires_at TIMESTAMPTZ NOT NULL);
CREATE TABLE IF NOT EXISTS portal.invites (
  id SERIAL PRIMARY KEY, token_hash TEXT UNIQUE NOT NULL, fee_bps INTEGER NOT NULL CHECK (fee_bps >= 0 AND fee_bps <= 2000),
  role TEXT NOT NULL DEFAULT 'client', note TEXT, created_by INTEGER, account_id INTEGER, max_uses INTEGER NOT NULL DEFAULT 1,
  uses INTEGER NOT NULL DEFAULT 0, expires_at TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS portal.password_tokens (token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL, expires_at TIMESTAMPTZ NOT NULL, used BOOLEAN NOT NULL DEFAULT FALSE);
CREATE TABLE IF NOT EXISTS portal.watchers (id SERIAL PRIMARY KEY, account_id INTEGER NOT NULL, token_hash TEXT UNIQUE NOT NULL, label TEXT, revoked BOOLEAN NOT NULL DEFAULT FALSE, created_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS portal.hashrate_samples (account TEXT NOT NULL, worker TEXT NOT NULL DEFAULT '', hashrate DOUBLE PRECISION NOT NULL, sampled_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE INDEX IF NOT EXISTS hs_acct_time ON portal.hashrate_samples (account, sampled_at);
CREATE TABLE IF NOT EXISTS portal.worker_status (account TEXT NOT NULL, worker TEXT NOT NULL, hashrate DOUBLE PRECISION NOT NULL DEFAULT 0, last_share_at TIMESTAMPTZ, online BOOLEAN NOT NULL DEFAULT FALSE, alerted BOOLEAN NOT NULL DEFAULT FALSE, PRIMARY KEY (account, worker));
CREATE TABLE IF NOT EXISTS portal.alerts_outbox (id SERIAL PRIMARY KEY, user_id INTEGER NOT NULL, subject TEXT NOT NULL, body TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), sent_at TIMESTAMPTZ);
CREATE TABLE IF NOT EXISTS portal.processed_blocks (block_hash TEXT PRIMARY KEY, height INTEGER NOT NULL, reward_zat BIGINT NOT NULL, status TEXT NOT NULL, processed_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS portal.credits (id SERIAL PRIMARY KEY, block_hash TEXT NOT NULL, height INTEGER NOT NULL, account TEXT NOT NULL, gross_zat BIGINT NOT NULL, fee_zat BIGINT NOT NULL, net_zat BIGINT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), UNIQUE (block_hash, account));
CREATE TABLE IF NOT EXISTS portal.fee_credits (id SERIAL PRIMARY KEY, block_hash TEXT NOT NULL, address TEXT NOT NULL, zat BIGINT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS portal.payout_batches (id SERIAL PRIMARY KEY, slot TEXT NOT NULL, status TEXT NOT NULL CHECK (status IN ('pending','approved','sent','failed','cancelled')), payload TEXT NOT NULL, txids TEXT, approved_by INTEGER, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), completed_at TIMESTAMPTZ);
CREATE TABLE IF NOT EXISTS portal.payouts (id SERIAL PRIMARY KEY, batch_id INTEGER NOT NULL, account TEXT NOT NULL, address TEXT NOT NULL, zat BIGINT NOT NULL, txid TEXT, status TEXT NOT NULL DEFAULT 'pending', created_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS portal.audit_log (id SERIAL PRIMARY KEY, user_id INTEGER, action TEXT NOT NULL, detail TEXT, ip TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now());
