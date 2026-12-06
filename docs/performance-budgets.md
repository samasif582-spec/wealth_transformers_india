# Performance Budgets & Profiling Analysis (Phase E)

This document defines the production performance budgets, resource ceilings, k6 load-test targets, and code-level profiling analysis for the WhatsApp CRM backend running on a **512 MB Render** container (`apps/backend/Dockerfile.prod`, `render.yaml`).

---

## 1. Service-Level Performance Budgets

### 1.1 Latency Targets (p50 / p95 / p99)

| Endpoint / Operation | Auth / Cache Profile | p50 | p95 | p99 | Notes |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `GET /api/v1/health/live` | Public, zero I/O | `< 5 ms` | `< 15 ms` | `< 30 ms` | Process liveness probe only |
| `GET /api/v1/health` | Public, DB + Redis + BullMQ (`2s` timeout) | `< 30 ms` | `< 150 ms` | `< 350 ms` | Meta check cached 60s (`META_CACHE_TTL_MS`) |
| `GET /api/v1/clients` | JWT, Redis cache-aside + indexed SQL | `< 40 ms` | `< 250 ms` | `< 500 ms` | `pg_trgm` / composite sort indexes (`ws1-query-audit.md`) |
| `GET /api/v1/analytics/dashboard` | JWT, Redis cache-aside (30s TTL) | `< 35 ms` | `< 300 ms` | `< 500 ms` | Cold cache miss runs `message_logs` range scan |
| `POST /api/v1/clients/events/ticket` | JWT, Redis `SET EX 60` | `< 20 ms` | `< 100 ms` | `< 250 ms` | Single-use SHA-256 ticket issuance |
| `POST /api/v1/campaigns` | JWT, audience count + Prisma insert | `< 120 ms` | `< 500 ms` | `< 1,000 ms` | Resolves `OPTED_IN` + `deleted_at IS NULL` count |
| `POST /api/v1/campaigns/:id/dispatch` | JWT, DB tx + BullMQ `addBulk` (500/chunk) | `< 300 ms` | `< 1,200 ms` | `< 2,500 ms` | 1,000 recipients = 2 `addBulk` Redis calls |

- **Aggregate API Threshold (`200 VUs`):** `p(95) < 500 ms` across `/clients`, `/analytics/dashboard`, and `/health`.
- **Error Rate Budget:** `http_req_failed < 1%` (`rate < 0.01`) for all steady-state API, ticket, and broadcast runs.

### 1.2 Database Connection Pool Budget

- **Configuration:** `buildPooledDatabaseUrl()` in `apps/backend/src/prisma/prisma.service.ts` defaults to `PRISMA_CONNECTION_LIMIT=10` and `PRISMA_POOL_TIMEOUT=10` (seconds).
- **Target Utilization:** **< 80% of `connection_limit`** under peak concurrency (i.e., `<= 8` active connections per instance on the default limit of `10`), leaving `>= 2` connections headroom to avoid `P2024` pool-timeout errors.
- **Cluster Math:** `(N_api_instances * connection_limit) + (N_worker_instances * worker_connection_limit) + 20–30% headroom <= PostgreSQL max_connections` (see `docs/connection-pooling.md`).

### 1.3 Memory Ceiling (512 MB Render Container)

| Component | Budget | Notes |
| :--- | :--- | :--- |
| Node.js V8 Heap (`--max-old-space-size`) | `<= 320 MB` | Recommended explicit `NODE_OPTIONS=--max-old-space-size=320` on 512 MB Render |
| Prisma Rust Query Engine + Native Buffers | `~45–65 MB` RSS | Shared native binary + TLS/OpenSSL buffers |
| Express + 500 SSE Socket Buffers | `~25–50 MB` RSS | ~50–100 KB per open `EventSource` socket + RxJS subscription |
| **Total Steady-State Container RSS** | **`< 380 MB`** | **~74% of 512 MB** (132 MB safety margin against Linux OOM `SIGKILL`) |

---

## 2. Load Test Suite (`tests/load/`)

| Script | Scenario | Key Thresholds |
| :--- | :--- | :--- |
| `tests/load/api-200-users.js` | 200 concurrent VUs hitting `/api/v1/clients`, `/api/v1/analytics/dashboard`, and `/api/v1/health` | `http_req_duration: p(95)<500`, `http_req_failed: rate<0.01` |
| `tests/load/broadcast-1000.js` | Create + dispatch campaign to 1,000 queued recipients and poll `/health` (`bullmq.depth`) + `/campaigns/:id` to completion | `http_req_failed: rate<0.01`, `broadcast_completed: rate==1` |
| `tests/load/sse-500-connections.js` | 500 concurrent VUs obtaining `/api/v1/clients/events/ticket` and opening SSE `/api/v1/clients/events?ticket=...` | `http_req_duration{name:sse_ticket}: p(95)<500`, `sse_stream_established: rate>0.99` |

### Running Locally / Against Staging

```bash
# 1. 200-VU API load test
k6 run -e BASE_URL=http://localhost:3000 -e ACCESS_TOKEN="$JWT" tests/load/api-200-users.js

# 2. 1,000-recipient broadcast dispatch & queue drain
k6 run -e BASE_URL=http://localhost:3000 -e ACCESS_TOKEN="$JWT" -e TEMPLATE_ID="$TPL_UUID" tests/load/broadcast-1000.js

# 3. 500 concurrent SSE connections
k6 run -e BASE_URL=http://localhost:3000 -e ACCESS_TOKEN="$JWT" tests/load/sse-500-connections.js
```

> **Note:** `POST /api/v1/auth/login` is rate-limited (`@Throttle({ default: { limit: 5, ttl: 60000 } })`). All three scripts authenticate **once** in `setup()` (or accept `ACCESS_TOKEN`) so VUs do not trip the login rate limiter.

---

## 3. Profiling Pass Analysis & Mitigations

### 3.1 BullMQ Listeners & Queue Connections

**Inspected Files:** `apps/backend/src/queue/campaign.worker.ts`, `apps/backend/src/campaigns/campaigns.service.ts`, `apps/backend/src/analytics/analytics.service.ts`, `apps/backend/src/health/health.controller.ts`

- **Current State:**
  - `CampaignWorker` creates a single BullMQ `Worker` on `campaign-messages` with `WORKER_CONCURRENCY=10`, rate limiter `WORKER_RATE_LIMIT_MAX=50` / `1000ms`, 3 event listeners (`completed`, `failed`, `error`), and closes the worker in `onModuleDestroy()`.
  - `CampaignsService` instantiates `this.campaignQueue = new Queue(...)` in its constructor and enqueues jobs via `addBulk()` in chunks of `500`.
  - `HealthController` lazily creates `this.ownedQueue` and closes it in `onModuleDestroy()`.
- **Observed Bottlenecks:**
  1. **Missing `OnModuleDestroy` in `CampaignsService`:** `this.campaignQueue` is never explicitly closed on shutdown, leaving an open Redis connection during graceful termination (`SIGTERM`).
  2. **Ephemeral `new Queue(...)` in `AnalyticsService`:** `retryFailedLog` / `retryAllFailedLogs` (`analytics.service.ts:362`) and queue-stats lookups construct a fresh `Queue` + `ioredis` TCP/TLS connection per call rather than reusing a shared injected `Queue`.
  3. **Memory/CPU under 1,000-job burst:** `DEFAULT_JOB_OPTIONS` retains completed jobs for 24h (`age: 86400`) and failed jobs for 7d (`age: 604800`) in Redis; high-frequency broadcasts accumulate Redis keyspace overhead if not bounded by `count`.
- **Mitigations:**
  - Export a single shared `CAMPAIGN_QUEUE` provider from `QueueModule` with `OnModuleDestroy` cleanup and inject it into `CampaignsService`, `AnalyticsService`, and `HealthController`.
  - Add `count` bounds to `removeOnComplete` (e.g., `{ age: 86400, count: 5000 }`) to cap Redis memory on Render Key Value.

### 3.2 SSE `EventSource` Fanout

**Inspected Files:** `apps/backend/src/clients/chat-events.service.ts`, `apps/backend/src/clients/clients.controller.ts`

- **Current State:**
  - `ClientsController.issueSseTicket` (`POST /api/v1/clients/events/ticket`) issues a 60s single-use token stored in Redis (`wt:sse:ticket:<sha256>`).
  - `ClientsController.streamChatEvents` (`GET /api/v1/clients/events?ticket=...`) consumes the ticket via `getDel` and returns `this.chatEvents.stream()`.
  - `ChatEventsService` maintains a single in-memory RxJS `Subject<ChatRealtimeEvent>` merged with a `20_000ms` heartbeat (`interval(20_000).pipe(startWith(-1))`).
- **Observed Bottlenecks:**
  1. **No Global or Per-User Connection Cap:** 500+ concurrent SSE clients each hold an Express `Response`, Node.js socket buffer, RxJS `merge` subscription, and 20s `interval` timer. Unbounded connections can exhaust the 512 MB Render memory ceiling or file descriptors.
  2. **Synchronous Fanout Storm During Broadcasts:** During a 1,000-recipient broadcast (`50–80 msg/s`), every `message:status` event calls `this.subject.next(...)`, which synchronously iterates and JSON-serializes payloads across all 500 connected subscribers (`25,000–40,000` dispatches/sec on the main event loop).
  3. **Single-Process Fanout:** `Subject` is process-local; scaling to `> 1` backend replica breaks cross-instance delivery unless bridged with Redis Pub/Sub.
- **Mitigations:**
  - Enforce an explicit `MAX_SSE_CONNECTIONS` guard (e.g., `500` total, `5` per user) returning `503 Service Unavailable` when saturated.
  - Coalesce or suppress bulk campaign `message:status` SSE fanout (or batch updates at 250–500ms intervals) so 1,000-recipient broadcasts do not saturate the event loop.
  - Bridge `ChatEventsService` via Redis Pub/Sub (`REDIS_URL`) before scaling horizontally beyond 1 API instance.

### 3.3 Prisma Connection Pool Saturation

**Inspected Files:** `apps/backend/src/prisma/prisma.service.ts`, `apps/backend/src/queue/campaign.worker.ts`, `apps/backend/src/analytics/analytics.service.ts`, `docs/connection-pooling.md`

- **Current State:**
  - `PrismaService` configures `connection_limit=10` and `pool_timeout=10s` per instance.
  - Redis cache-aside (`RedisService`) fronts hot read paths (`/clients`, `/clients/stats`, `/analytics/dashboard`), and `202612060002_ws1_query_indexes` eliminates full table scans on hot queries.
- **Observed Bottlenecks:**
  1. **API + Worker Pool Contention on Single Container:** When `CampaignWorker` runs inside the same process as the HTTP API (`WORKER_CONCURRENCY=10`), 10 concurrent worker jobs (each issuing 3–5 Prisma queries) compete directly with 200 concurrent API VUs for the same 10-connection pool. Under a simultaneous `/analytics/dashboard` cache miss, active demand exceeds `8` connections (`80%` threshold) and risks `P2024` (`pool_timeout=10s`).
  2. **Cold-Cache Thundering Herd on `/analytics/dashboard`:** If the 30s cache key expires while 200 VUs are polling, multiple concurrent requests execute `getTimeSeries` against `message_logs` simultaneously.
- **Mitigations:**
  - Keep API and worker processes separated when scaling beyond staging, or size `PRISMA_CONNECTION_LIMIT=12` (within PostgreSQL `max_connections` budget) with `WORKER_CONCURRENCY=10`.
  - Use single-flight / lock coalescing (`RedisLockService`) on `/analytics/dashboard` cache population so only 1 request queries PostgreSQL on cache expiry.
  - Introduce PgBouncer in transaction pooling mode (`pgbouncer=true`) if aggregate connections exceed `80%` of PostgreSQL `max_connections`.
