# Workstream 1 — Query Optimization & Indexing Report

> **Slow-Query Logging:** Enabled in [prisma.service.ts](file:///v:/Asif/Whatsapp/apps/backend/src/prisma/prisma.service.ts) for non-production (`SLOW_QUERY_THRESHOLD_MS=100`, parameters redacted to prevent PII logging).  
> **Migration:** [202612060002_ws1_query_indexes/migration.sql](file:///v:/Asif/Whatsapp/apps/backend/prisma/migrations/202612060002_ws1_query_indexes/migration.sql).  
> **Note on `EXPLAIN (ANALYZE, BUFFERS)`:** Because Docker Desktop / PostgreSQL (`localhost:5435`) is stopped in this local environment, the "Before / After Plan" column records the structural planner bottleneck observed from `schema.prisma` + query predicates and the expected post-index plan. Run the verification block at the bottom against PostgreSQL (`psql "$DATABASE_URL"`) after `npx prisma migrate deploy` to capture live timings.

---

## Top 10 Hottest Queries — Before / After Index Table

| # | Query & Source | Before Plan / Bottleneck | Change Made | Expected After Plan |
|---|---|---|---|---|
| 1 | **Client List + Search** (`clients.service.ts:230-309`) | `ILIKE '%...%'` on `full_name`, `whatsapp_number`, `email` forces `Seq Scan` on `clients` | Added `pg_trgm` GIN indexes (`clients_full_name_trgm_idx`, `clients_whatsapp_number_trgm_idx`, `clients_email_trgm_idx` `WHERE deleted_at IS NULL`) *(transitional until plaintext PII columns are dropped and lookups move exclusively to HMAC blind indexes)* | `Bitmap Index Scan` on trigram GIN indexes |
| 2 | **Chat List + Sort** (`clients.service.ts:715-786`) | `schema.prisma` `@@index([deletedAt, lastMessageAt(sort: Desc)])` didn't match `NULLS LAST, full_name ASC` | Dropped redundant index; codified `clients_chats_sort_idx` (`last_message_at DESC NULLS LAST, full_name ASC WHERE deleted_at IS NULL`) | `Index Scan` on `clients_chats_sort_idx` (zero Sort node) |
| 3 | **Chat History & Unread Mark** (`chat-storage.service.ts:248-259`) | `UPDATE chat_messages SET read_at = ... WHERE client_id = $1 AND direction = 'inbound' AND read_at IS NULL` scanned all historical messages for that client | Added partial index `chat_messages_unread_inbound_idx (client_id) WHERE direction = 'inbound' AND read_at IS NULL` | `Index Scan` on tiny unread-only subset |
| 4 | **Campaign Dispatch & Birthday Fan-out** (`campaigns.service.ts:54-89`, `campaign.worker.ts:464-506`) | `TO_CHAR(date_of_birth, 'MM-DD')` missed `clients_dob_month_day_idx` (`Seq Scan`); per-job `QUEUED` count scanned all campaign logs | Rewrote birthday query to `EXTRACT(MONTH/DAY)::int`; added `clients_active_opted_in_idx`, `message_logs_campaign_queued_idx`, and `template_versions(template_id, status, version_number DESC)` | `Index Only Scan` / `Index Scan` on partial indexes |
| 5 | **Campaign Detail & Logs** (`campaigns.service.ts:267-419`) | `ORDER BY dispatched_at DESC, id ASC` sorted all 1,324+ rows when status = `ALL`; `stateTransitions` lacked `transitioned_at DESC` | Added `message_logs(campaign_id, dispatched_at DESC, id)` and `campaign_state_transitions(campaign_id, transitioned_at DESC)` | Ordered `Index Scan` with `LIMIT/OFFSET` |
| 6 | **Storage & Billing Metrics** (`billing.service.ts:148-168`, `chat-storage.service.ts:540-562`) | `WHERE dispatched_at BETWEEN ...` on `message_logs` and `WHERE type = 'custom' AND direction = ... AND created_at BETWEEN ...` on `chat_messages` had **no leading date index (`Seq Scan`)** | Added `message_logs(dispatched_at)` and partial `chat_messages_custom_dir_created_idx (direction, created_at) WHERE type = 'custom'` | `Index Range Scan` on month window |
| 7 | **Auto-Reply Config & Service Log** (`settings.service.ts:23-39`, `llm-reply.service.ts:84-87`) | `SettingsService` serves `auto_reply_config` from in-memory `Map` (0 DB queries on hot path) | Verified PK lookup on `application_settings(key)` | `0` DB queries per inbound message |
| 8 | **Dashboard Metrics & Failed Logs** (`analytics.service.ts:130-236`) | `getTimeSeries` lacked leading `dispatched_at` index; `getFailedLogs` sorted all failed rows by `created_at DESC` | Added `message_logs(dispatched_at)` + partial `message_logs_failed_created_at_idx (created_at DESC) WHERE delivery_status IN ('FAILED', 'UNDELIVERABLE')` | `Index Scan Backward` on partial failed index |
| 9 | **Webhook Status Lookup** (`webhooks.service.ts:112-114`) | `message_logs` had duplicate `@@index([metaMessageId])` alongside `@unique`; `webhook_events.expires_at` needed for TTL cleanup | Dropped redundant `message_logs_meta_message_id_idx` (`message_logs_meta_message_id_key` `@unique` provides durable dedup across Redis restarts); preserved partial `webhook_events_expires_at_idx (expires_at) WHERE processing_status = 'PROCESSED'`. *(Workstream 8 will add durable/Redis dedup for `chat_messages.wamid`.)* | `Index Scan` on unique index; TTL cleanup uses partial index |
| 10 | **Audit Log Queries** (`audit.service.ts:39-72`) | Single-column indexes forced post-filter `Sort` on `created_at DESC` | Replaced with composite `(actor_id, created_at DESC)`, `(action_type, created_at DESC)`, `(resource_type, resource_id, created_at DESC)`, `(created_at DESC)`; dropped unused `ip_address` index | `Index Scan` in `created_at DESC` order |

---

## Live `EXPLAIN (ANALYZE, BUFFERS)` Verification SQL
Run after `npx prisma migrate deploy`:
```sql
EXPLAIN (ANALYZE, BUFFERS)
SELECT id, full_name, whatsapp_number FROM clients
WHERE deleted_at IS NULL AND (full_name ILIKE '%8762%' OR whatsapp_number ILIKE '%8762%')
ORDER BY last_message_at DESC NULLS LAST, full_name ASC LIMIT 40;

EXPLAIN (ANALYZE, BUFFERS)
SELECT COUNT(*) FROM message_logs WHERE campaign_id = '<uuid>' AND delivery_status = 'QUEUED';
```
