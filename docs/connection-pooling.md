# PostgreSQL Connection Pooling Strategy (WS4)

## Overview

Each backend instance manages its own Prisma connection pool via parameters normalized into `DATABASE_URL` by `buildPooledDatabaseUrl()` in `apps/backend/src/prisma/prisma.service.ts`.

### Pool Parameters & Defaults

| Parameter | Environment Variable | Default | Purpose |
| :--- | :--- | :--- | :--- |
| `connection_limit` | `PRISMA_CONNECTION_LIMIT` | `10` | Maximum concurrent PostgreSQL connections opened by a single PrismaClient instance. |
| `pool_timeout` | `PRISMA_POOL_TIMEOUT` | `10` (seconds) | Maximum time a query waits for an available connection from the pool before failing. |

- `buildPooledDatabaseUrl()` preserves all existing query parameters (e.g., `sslmode=require`, `schema=public`).
- If `connection_limit` or `pool_timeout` is already explicitly specified in `DATABASE_URL`, the explicit value is preserved.

---

## Connection Math

All application instances share the PostgreSQL server's `max_connections` budget:

```text
(N_api_instances * connection_limit) + (N_worker_instances * worker_connection_limit) + headroom <= PostgreSQL max_connections
```

### Example Sizing (PostgreSQL `max_connections = 100`)

| Component | Count | `connection_limit` | Total Connections |
| :--- | :--- | :--- | :--- |
| Backend API Instances | 4 | 10 | 40 |
| Dedicated Worker / Cron Instances | 2 | 10 | 20 |
| Admin / Migrations / Monitoring / Superuser Headroom | — | — | 40 |
| **Total** | | | **100** (`<= max_connections`) |

Always reserve **at least 20–30% headroom** (or a minimum of 15–20 connections) for Prisma migrations (`prisma migrate deploy`), ad-hoc operational diagnostics, replication slots, and PostgreSQL superuser reserved connections.

---

## BullMQ Connection Isolation

**BullMQ does NOT share the PostgreSQL / Prisma connection pool.**

- BullMQ runs on its own dedicated `ioredis` connections (`maxRetriesPerRequest: null`, blocking `BRPOPLPUSH`/`BZPOPMIN` commands) configured in the queue module.
- `RedisService` and `RedisLockService` use a separate `ioredis` client (`maxRetriesPerRequest: 3`, bounded `commandTimeout: 2000`).
- Scaling BullMQ worker concurrency only increases PostgreSQL pressure when job processors execute Prisma queries—account for active worker processes in the connection math above.

---

## When PgBouncer (Transaction Mode) Becomes Necessary

PgBouncer is **not** deployed today. Introduce PgBouncer in **transaction pooling mode** when any of the following conditions occur:

1. **Horizontal scale saturation**: `(instances * connection_limit) + headroom` exceeds `80%` of PostgreSQL `max_connections` (typically > 8–10 backend/worker replicas on a standard RDS/managed Postgres instance).
2. **High idle-in-pool ratio**: Many replicas hold idle connections while `pg_stat_activity` shows low active query concurrency but high connection count.
3. **Ephemeral / bursty compute**: Autoscaling pods or short-lived workers frequently open and tear down TCP/TLS connections, causing PostgreSQL backend fork overhead.

### Migration Notes When Adopting PgBouncer

- Set `pgbouncer=true` on `DATABASE_URL` (disables Prisma prepared statements, which are incompatible with transaction-mode pooling).
- Keep `connection_limit` per app instance modest (e.g., `5–10`) so no single instance starves the PgBouncer pool.
- Run `prisma migrate deploy` against a **direct** PostgreSQL connection (or session-mode pool) rather than transaction-mode PgBouncer, as DDL and advisory locks require session affinity.
