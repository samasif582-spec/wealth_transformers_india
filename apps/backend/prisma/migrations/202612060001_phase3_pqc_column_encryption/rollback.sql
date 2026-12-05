-- Rollback migration for 202612060001_phase3_pqc_column_encryption
-- Drops additive encrypted BYTEA columns and blind-index columns cleanly.

DROP INDEX IF EXISTS "clients_whatsapp_number_hash_key";
DROP INDEX IF EXISTS "clients_email_hash_idx";

ALTER TABLE "chat_messages"
  DROP COLUMN IF EXISTS "body_enc",
  DROP COLUMN IF EXISTS "body_kid";

ALTER TABLE "clients"
  DROP COLUMN IF EXISTS "whatsapp_number_hash",
  DROP COLUMN IF EXISTS "email_hash",
  DROP COLUMN IF EXISTS "whatsapp_number_enc",
  DROP COLUMN IF EXISTS "email_enc",
  DROP COLUMN IF EXISTS "date_of_birth_enc",
  DROP COLUMN IF EXISTS "pii_kid";

ALTER TABLE "users"
  DROP COLUMN IF EXISTS "totp_secret_enc",
  DROP COLUMN IF EXISTS "totp_secret_kid";
