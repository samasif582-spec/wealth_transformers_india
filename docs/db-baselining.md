# PostgreSQL & Prisma Migration Baselining Runbook

This guide covers how to baseline an existing non-empty PostgreSQL database when Prisma fails with `P3005`, why environments must strictly separate `migrate dev` from `migrate deploy`, and how to provision a clean Render staging PostgreSQL instance.

---

## 1. Resolving `P3005` on an Existing Non-Empty PostgreSQL Database

If a database was previously initialized via `prisma db push` or manual SQL (so tables already exist without a matching `_prisma_migrations` table), running `npx prisma migrate deploy` fails with:

```text
Error: P3005
The database schema is not empty. Read more about how to baseline an existing production database: https://pris.ly/d/migrate-baseline
```

### Step-by-Step Baseline Procedure

1. **Take a snapshot / backup first** (Render Dashboard → Postgres → Backups, or `pg_dump`).
2. **Inspect the migration directory** in `apps/backend/prisma/migrations/`:
   ```bash
   ls apps/backend/prisma/migrations
   # 202612060001_phase3_pqc_column_encryption
   # 202612060002_ws1_query_indexes
   # 202612060003_ws6_optimistic_locking
   # 202612060004_message_status_events
   ```
3. **Verify which schema changes are already present** in the target database before marking any migration as applied.
4. **Mark already-applied migrations as resolved** (from `apps/backend` with `DATABASE_URL` pointing at the target DB):
   ```bash
   cd apps/backend
   npx prisma migrate resolve --applied 202612060001_phase3_pqc_column_encryption
   ```
   Repeat `--applied <migration_name>` only for migrations whose DDL has **already** been executed against that database. Do **not** mark unapplied migrations as `--applied`.
5. **Check migration status**:
   ```bash
   npx prisma migrate status
   ```
   Confirm that already-present migrations show as applied and only genuinely pending migrations remain.
6. **Deploy remaining pending migrations**:
   ```bash
   npx prisma migrate deploy
   ```
   `prisma migrate deploy` will execute only the remaining unapplied migrations in chronological order and record them in `_prisma_migrations`.

---

## 2. `prisma migrate dev` vs `prisma migrate deploy` vs `prisma db push`

| Command | Allowed Environments | Behavior |
| --- | --- | --- |
| `npx prisma migrate dev` | **Local development only** | Generates new SQL migration files from `schema.prisma` diffs, applies them, and resets/recreates the shadow DB (and may prompt to reset the dev DB on drift). **Never** run against staging or production. |
| `npx prisma migrate deploy` | **Staging & Production (CI/CD)** | Applies committed `apps/backend/prisma/migrations/*` files deterministically, never creates new migrations, never resets data, and records each applied migration in `_prisma_migrations`. |
| `npx prisma db push` | **Scratch / ephemeral local experiments only** | Syncs `schema.prisma` directly to the DB **without** creating or recording entries in `_prisma_migrations`. |

### Why Staging & Production Must NEVER Use `prisma db push`

- **Breaks migration history**: `_prisma_migrations` is left empty or out of sync, causing subsequent `prisma migrate deploy` runs to fail with `P3005` or re-run DDL that already exists.
- **No reviewable SQL audit trail**: `db push` can drop columns, rename tables, or alter constraints without a reviewed SQL migration file in Git.
- **Zero-downtime & rollback risk**: Production schema changes (such as PQC column encryption backfills, indexes, and optimistic-locking version columns) require explicit, ordered SQL migrations tested in staging via `prisma migrate deploy`.

---

## 3. Provisioning a Clean Render Staging PostgreSQL Database

1. **Create the PostgreSQL instance in Render**:
   - In the Render Dashboard, click **New + → PostgreSQL**.
   - Name it (e.g., `wt-whatsapp-staging-db`), select the same region as your staging web/worker services, and choose PostgreSQL 16 (matching production).
2. **Wire environment variables on the staging backend & worker services**:
   - Set `DATABASE_URL` to the **Internal Database URL** from the new Render Postgres instance (for Render-hosted services) or **External Database URL** (for local CLI migration runs, with `?sslmode=require`).
3. **Run migrations against the clean database**:
   ```bash
   cd apps/backend
   DATABASE_URL="postgres://<user>:<password>@<host>/<db>?sslmode=require" npx prisma migrate deploy
   ```
   On a brand-new empty Render PostgreSQL database, `prisma migrate deploy` creates `_prisma_migrations` and applies every migration in `apps/backend/prisma/migrations/` cleanly without needing `migrate resolve`.
4. **Verify status & seed staging data (optional)**:
   ```bash
   npx prisma migrate status
   npx prisma db seed
   ```
5. **Configure Render Build/Start or Pre-Deploy Command**:
   - Set the staging service Pre-Deploy Command (or release step) to:
     ```bash
     npm run db:migrate:deploy --workspace=apps/backend
     ```
   - Never use `prisma db push` or `prisma migrate dev` in Render build/start scripts.
