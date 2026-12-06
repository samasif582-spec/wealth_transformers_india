# Data Consistency Model & Read-Replica Roadmap (WS9 & WS10)

## WS9: Per-Store Consistency Posture

This system combines four distinct state stores. Each store has explicit consistency guarantees and failure-handling rules so callers never assume stronger semantics than a store provides.

| Store | Consistency Model | Authority & Durability | Key Rules |
| :--- | :--- | :--- | :--- |
| **PostgreSQL (via Prisma)** | **Strongly Consistent** (ACID, Read Committed) | **System of Record** | All authoritative writes (clients, campaigns, message logs, templates, users, settings) commit to PostgreSQL first. |
| **Redis (`RedisService`, `RedisLockService`)** | **Eventually Consistent** (cache / pub-sub) & **Atomic Single-Key** (locks/rate-limits) | Ephemeral / Bounded TTL | All cache keys use `wt:cache:*` with bounded positive TTLs (WS2). Never cache decrypted PII. Cache invalidation happens on write via `invalidateCache` / `invalidateCachePrefix`; stale reads are bounded by TTL. Distributed locks use `wt:lock:*` (`SET NX PX` + Lua compare-and-delete/pexpire). |
| **SSE (`ChatEventsService`)** | **Last-Write-Wins** (best-effort push) with **Server Authority** | Non-durable transport | SSE events notify connected clients of state changes; PostgreSQL remains authoritative. Clients reconcile missed events on reconnect by re-fetching from REST endpoints. Multi-instance fanout uses Redis Pub/Sub. |
| **BullMQ** | **At-Least-Once Delivery** | Redis-backed persistent queue | Jobs may be retried or delivered more than once on worker crash/stalled-lock recovery. All job handlers **must be idempotent** (dedup keys `wt:dedup:*` or DB unique constraints / conditional updates). |

### Cross-Store Ordering Rules

1. **Write-through order**: Commit to PostgreSQL first, then invalidate `wt:cache:*` keys, then emit SSE / enqueue BullMQ jobs.
2. **Never treat Redis cache as authoritative**: A Redis miss or eviction must transparently fall back to PostgreSQL.
3. **Idempotent async consumers**: Webhook processors and campaign dispatch workers must tolerate duplicate BullMQ deliveries without sending duplicate WhatsApp messages.

---

## WS10: Read Replicas (DEFERRED — Do Not Implement Yet)

Read replicas are **deferred** until primary database read load justifies the operational complexity and replica-lag handling.

### Trigger Criteria

Evaluate and implement read-replica routing when **any** of the following sustained thresholds are observed over a 7-day window:

1. **Primary CPU utilization** sustains **> 65%** during normal traffic (excluding scheduled batch/migration spikes) with read queries accounting for **> 60%** of total DB time.
2. **Primary read IOPS / latency**: `p95` read query latency exceeds **50 ms** for indexed `SELECT` queries due to read-write contention.
3. **Analytics / export interference**: Long-running dashboard aggregations or campaign CSV exports degrade transactional webhook ingestion or chat-send latency.

### Planned Implementation Path

1. **Environment & Configuration**:
   - Add optional `DATABASE_REPLICA_URL` (normalized through `buildPooledDatabaseUrl()`).
   - Instantiate a read-only `PrismaClient` (or Prisma Client Extension `$extends`) pointing to `DATABASE_REPLICA_URL`, falling back to the primary client when `DATABASE_REPLICA_URL` is unset.
2. **Prisma Client Extension Routing**:
   - Route explicit read-only operations (`findMany`, `findFirst`, `count`, `aggregate`, `groupBy`) to the replica **only** for lag-tolerant queries.
   - Keep all writes (`create`, `update`, `upsert`, `delete`, `$transaction`) on the primary.
3. **Replica Lag Tolerance per Query Class**:
   - **Zero lag tolerance (Primary only)**: Auth/session checks, webhook deduplication, campaign dispatch state transitions, post-write read-your-own-writes flows.
   - **Low lag tolerance (< 1–2s, Replica eligible)**: Client directory search, chat history pagination (with primary fallback on recent writes).
   - **High lag tolerance (5–30s, Replica preferred)**: Dashboard analytics, campaign reporting, CSV/PDF exports.

---

## Message Status Event Retention Policy

- **`message_status_events` (PostgreSQL)**: Single source of truth for per-message delivery timelines (`sent`, `delivered`, `read`, `failed`, `undeliverable`). Stores only non-PII fields (`wamid`, `client_id`, `message_log_id`, `status`, `occurred_at`, `error_code`, `error_message`) — raw Meta webhook payloads and recipient phone numbers are never persisted.
- **Retention Window**: **12 months (365 days)** from `occurred_at`.
- **Automated Cleanup**: `WebhooksService.pruneOldStatusEvents(365)` runs on a daily interval (`onModuleInit`, unref'd timer) and deletes rows where `occurred_at < now() - interval '365 days'` using the `message_status_events_occurred_at_idx` index.
- **SSE Payload Discipline**: Real-time `message:status` SSE events emit only the slim delta (`clientId`, `wamid`, `status`, `timestamp`, `errorCode`, `errorMessage`); the Message Info UI fetches full timelines on demand via `GET /api/v1/clients/:id/messages/:wamid/status-events`.
