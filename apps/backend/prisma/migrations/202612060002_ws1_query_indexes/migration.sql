-- Workstream 1: Query Optimization & Indexing
-- Idempotent migration adding justified composite/partial/trigram indexes and dropping redundant ones.

CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- 1. Clients: trigram GIN indexes for ILIKE '%...%' search & partial indexes for chat sort / audience fan-out
CREATE INDEX IF NOT EXISTS "clients_full_name_trgm_idx"
  ON "clients" USING GIN ("full_name" gin_trgm_ops) WHERE "deleted_at" IS NULL;

CREATE INDEX IF NOT EXISTS "clients_whatsapp_number_trgm_idx"
  ON "clients" USING GIN ("whatsapp_number" gin_trgm_ops) WHERE "deleted_at" IS NULL;

CREATE INDEX IF NOT EXISTS "clients_email_trgm_idx"
  ON "clients" USING GIN ("email" gin_trgm_ops) WHERE "deleted_at" IS NULL;

CREATE INDEX IF NOT EXISTS "clients_chats_sort_idx"
  ON "clients" ("last_message_at" DESC NULLS LAST, "full_name" ASC)
  WHERE "deleted_at" IS NULL;

CREATE INDEX IF NOT EXISTS "clients_active_opted_in_idx"
  ON "clients" ("category_tier", "preferred_language")
  WHERE "deleted_at" IS NULL AND "account_status" = 'ACTIVE' AND "communication_consent" = 'OPTED_IN';

DROP INDEX IF EXISTS "clients_whatsapp_number_idx";
DROP INDEX IF EXISTS "clients_email_idx";
DROP INDEX IF EXISTS "clients_deleted_at_last_message_at_idx";

-- 2. Template versions: include version_number DESC for latest approved version lookup
CREATE INDEX IF NOT EXISTS "template_versions_template_id_status_version_number_idx"
  ON "template_versions" ("template_id", "status", "version_number" DESC);
DROP INDEX IF EXISTS "template_versions_template_id_status_idx";

-- 3. Campaign state transitions: include transitioned_at DESC
CREATE INDEX IF NOT EXISTS "campaign_state_transitions_campaign_id_transitioned_at_idx"
  ON "campaign_state_transitions" ("campaign_id", "transitioned_at" DESC);
DROP INDEX IF EXISTS "campaign_state_transitions_campaign_id_idx";

-- 4. Message logs: campaign log pagination, billing/timeseries range, partial queued & failed indexes
CREATE INDEX IF NOT EXISTS "message_logs_campaign_id_dispatched_at_id_idx"
  ON "message_logs" ("campaign_id", "dispatched_at" DESC, "id" ASC);

CREATE INDEX IF NOT EXISTS "message_logs_dispatched_at_idx"
  ON "message_logs" ("dispatched_at");

CREATE INDEX IF NOT EXISTS "message_logs_campaign_queued_idx"
  ON "message_logs" ("campaign_id")
  WHERE "delivery_status" = 'QUEUED';

CREATE INDEX IF NOT EXISTS "message_logs_failed_created_at_idx"
  ON "message_logs" ("created_at" DESC)
  WHERE "delivery_status" IN ('FAILED', 'UNDELIVERABLE');

DROP INDEX IF EXISTS "message_logs_meta_message_id_idx";
DROP INDEX IF EXISTS "message_logs_idempotency_key_idx";
DROP INDEX IF EXISTS "message_logs_client_id_dispatched_at_idx";
DROP INDEX IF EXISTS "message_logs_analytics_idx";

-- 5. Chat messages: unread inbound partial index & custom billing count partial index
CREATE INDEX IF NOT EXISTS "chat_messages_unread_inbound_idx"
  ON "chat_messages" ("client_id")
  WHERE "direction" = 'inbound' AND "read_at" IS NULL;

CREATE INDEX IF NOT EXISTS "chat_messages_custom_dir_created_idx"
  ON "chat_messages" ("direction", "created_at")
  WHERE "type" = 'custom';

-- 6. Webhook events: drop unused indexes (keep webhook_events_expires_at_idx partial index for TTL cleanup)
DROP INDEX IF EXISTS "webhook_events_meta_message_id_idx";
DROP INDEX IF EXISTS "webhook_events_received_at_idx";
CREATE INDEX IF NOT EXISTS "webhook_events_expires_at_idx"
  ON "webhook_events" ("expires_at")
  WHERE "processing_status" = 'PROCESSED';

-- 7. Audit logs: composite filter + created_at DESC indexes; drop unused ip_address index
CREATE INDEX IF NOT EXISTS "audit_logs_actor_id_created_at_idx"
  ON "audit_logs" ("actor_id", "created_at" DESC);
CREATE INDEX IF NOT EXISTS "audit_logs_action_type_created_at_idx"
  ON "audit_logs" ("action_type", "created_at" DESC);
CREATE INDEX IF NOT EXISTS "audit_logs_resource_type_resource_id_created_at_idx"
  ON "audit_logs" ("resource_type", "resource_id", "created_at" DESC);
CREATE INDEX IF NOT EXISTS "audit_logs_created_at_desc_idx"
  ON "audit_logs" ("created_at" DESC);

DROP INDEX IF EXISTS "audit_logs_actor_id_idx";
DROP INDEX IF EXISTS "audit_logs_action_type_idx";
DROP INDEX IF EXISTS "audit_logs_resource_type_resource_id_idx";
DROP INDEX IF EXISTS "audit_logs_created_at_idx";
DROP INDEX IF EXISTS "audit_logs_ip_address_idx";
