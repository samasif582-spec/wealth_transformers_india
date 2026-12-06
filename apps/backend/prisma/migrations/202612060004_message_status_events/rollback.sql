-- Rollback for 202612060004_message_status_events
DROP INDEX IF EXISTS "message_status_events_occurred_at_idx";
DROP INDEX IF EXISTS "message_status_events_client_id_occurred_at_idx";
DROP INDEX IF EXISTS "message_status_events_wamid_occurred_at_idx";
DROP TABLE IF EXISTS "message_status_events";
