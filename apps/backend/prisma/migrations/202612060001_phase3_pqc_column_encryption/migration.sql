-- Phase 3: PostgreSQL Column-Level Hybrid PQC Envelope Encryption & Blind Indexes
-- Additive, non-destructive migration (idempotent via IF NOT EXISTS).
-- NOTE: Backfill runs separately via scripts/pqc-backfill.ts (never inside container CMD).

-- 1. Widen users.password_hash from VARCHAR(72) to VARCHAR(255) for Argon2id hashes,
--    and add hybrid PQC encrypted TOTP secret + key identifier (kid).
ALTER TABLE "users"
  ALTER COLUMN "password_hash" TYPE VARCHAR(255);

ALTER TABLE "users"
  ADD COLUMN IF NOT EXISTS "totp_secret_enc" BYTEA,
  ADD COLUMN IF NOT EXISTS "totp_secret_kid" VARCHAR(64);

-- 2. Add hybrid PQC encrypted PII columns + deterministic HMAC-SHA-256 blind indexes on clients.
ALTER TABLE "clients"
  ADD COLUMN IF NOT EXISTS "whatsapp_number_hash" VARCHAR(64),
  ADD COLUMN IF NOT EXISTS "email_hash" VARCHAR(64),
  ADD COLUMN IF NOT EXISTS "whatsapp_number_enc" BYTEA,
  ADD COLUMN IF NOT EXISTS "email_enc" BYTEA,
  ADD COLUMN IF NOT EXISTS "date_of_birth_enc" BYTEA,
  ADD COLUMN IF NOT EXISTS "pii_kid" VARCHAR(64);

CREATE UNIQUE INDEX IF NOT EXISTS "clients_whatsapp_number_hash_key"
  ON "clients"("whatsapp_number_hash");

CREATE INDEX IF NOT EXISTS "clients_email_hash_idx"
  ON "clients"("email_hash");

-- 3. Add hybrid PQC encrypted body column + kid on chat_messages.
ALTER TABLE "chat_messages"
  ADD COLUMN IF NOT EXISTS "body_enc" BYTEA,
  ADD COLUMN IF NOT EXISTS "body_kid" VARCHAR(64);
