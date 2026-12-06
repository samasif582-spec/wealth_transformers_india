# Production Operations, Alerting & Runbook

**Branch / Baseline:** `feat/ws2-redis-cache-aside` (Phase B)  
**Scope:** Health checks, external uptime monitoring, alert thresholds & routing, graceful shutdown (`SIGTERM`), Sentry staging verification, and CI quality gates.

---

## 1. Health Checks & Uptime Monitoring

### Endpoints

| Probe | Endpoint | Purpose | Checks Performed |
|---|---|---|---|
| **Liveness** | `GET /api/v1/health/live` | Confirms the Node.js/NestJS process is alive and responsive (no external I/O). | Process event-loop responsiveness (`200 OK`). |
| **Readiness** | `GET /api/v1/health` | **Render health-check path.** Confirms all critical dependencies are ready to serve traffic. | Postgres (`SELECT 1`), Redis (`PING`), BullMQ queue depth & oldest-job age, disk free space, and 60s-cached Meta `HEAD` reachability check. |

> [!NOTE]
> Configure Render's **Health Check Path** to `/api/v1/health`. Use `/api/v1/health/live` only for lightweight process liveness checks so transient downstream blips do not trigger unnecessary container restarts while readiness alerts fire.

### External Uptime Monitor

Configure an external uptime monitor (**BetterStack**, **UptimeRobot**, or **Pingdom**) against the production readiness endpoint:

- **Target URL:** `https://<api-domain>/api/v1/health`
- **Method:** `GET` (expected `200 OK` with `"status": "healthy"`)
- **Polling Interval:** `60s`
- **Confirmation Threshold:** **2 consecutive failures** (2 minutes) before paging on-call, preventing false pages on single-packet network blips.
- **Timeout:** `10s` per probe.

---

## 2. Alert Thresholds & Routing

### Alert Routing Channels

All production alerts route to operator-configurable channels:

- **Slack:** `#ops-alerts` (configured via webhook / BetterStack / Sentry integration)
- **Email / Paging:** On-call email distribution list (e.g., `oncall@<domain>`)

### Thresholds & Triage Actions

| Signal | Threshold | Severity | Triage / Immediate Action |
|---|---|---|---|
| **Worker failed-job count** | `> 0` sustained for `5 min` | High | Inspect BullMQ failed jobs (job name, error code, stack trace in Sentry). Check downstream Meta/n8n/Postgres availability before retrying DLQ jobs. |
| **BullMQ queue backlog** | `> 500` waiting jobs | High | Check worker process health, CPU/memory saturation, and external API latency (Meta / n8n). Scale worker concurrency or instances if healthy but under load. |
| **Oldest queued job age** | `> 15 min` | Critical | Indicates stalled workers or blocked queue processing. Verify Redis connectivity, worker heartbeats, and lock expirations; restart stalled worker if needed. |
| **Sentry error rate spike** | `> 1%` of requests **or** `> 10` events/min | Critical | Open Sentry Issues sorted by `Last Seen`. Filter by `reqId` tag to correlate with structured Pino logs (`apps/backend`). Roll back recent deploy if regression is confirmed. |
| **Chat-storage disk usage** | `> 80%` | Warning / High | Check disk free space on persistent volume / chat-storage mount. Prune expired temporary media or expand volume capacity before reaching 95%. |
| **Redis memory evictions** | `evicted_keys > 0` | Critical | Redis is evicting keys under memory pressure (risks losing BullMQ job state, rate-limit counters, or cache). Inspect `INFO memory` / `INFO stats`, increase Redis `maxmemory` / plan tier, and verify TTLs on cache keys. |

---

## 3. Graceful Shutdown (`SIGTERM`) & Sentry Staging Verification

### Verifying `SIGTERM` Shutdown Stages Locally

The backend executes an ordered shutdown sequence on `SIGTERM` so in-flight requests and queued jobs are not dropped:

1. **Stop accepting** new HTTP connections (`server.close` / NestJS shutdown hook).
2. **Drain webhooks** — allow in-flight Meta/internal webhook handlers to finish.
3. **Close BullMQ** — pause/close workers and queue connections cleanly.
4. **Close SSE** — terminate active Server-Sent Events streams cleanly.
5. **Flush Sentry** — `Sentry.close(...)` flushes buffered error events before process exit.

**Local verification steps:**

1. Start Redis, Postgres, and the backend locally (`npm run dev` or `node dist/src/main.js` inside `apps/backend`).
2. Confirm readiness:
   ```bash
   curl -s http://localhost:3001/api/v1/health
   ```
3. Send `SIGTERM` to the backend Node process:
   - **Linux/macOS:** `kill -TERM <pid>`
   - **Windows (PowerShell):** `Stop-Process -Id <pid>` (or test inside Docker/WSL2 with `docker kill --signal=SIGTERM <container>`).
4. Inspect structured logs and verify all 5 stages log in order (`stop accepting` → `drain webhooks` → `close BullMQ` → `close SSE` → `flush Sentry`) and the process exits with code `0` without hanging.

### Verifying Sentry in Staging (`reqId` Correlation)

Before promoting a release to production, verify end-to-end error capture and request correlation in staging:

1. Ensure `SENTRY_DSN` is set in the staging environment and `SENTRY_ENVIRONMENT=staging`.
2. Trigger a deliberate test error against a staging route (e.g., an unhandled test exception or temporary debug trigger) while capturing the response headers / `x-request-id`.
3. Open **Sentry UI** → **Issues** (filtered to `environment:staging`).
4. Confirm the event appears within ~10–30 seconds and check:
   - The **`reqId`** tag is present and matches the `x-request-id` / Pino log `reqId` for that request.
   - No PII, message bodies, auth tokens, decrypted values, or KEM/blind-index keys appear in breadcrumbs, request payloads, or extra context.

---

## 4. CI & Code Quality Rules

### ESLint Warning Ceiling

- **Baseline ceiling:** **736 warnings** (Phase A baseline). CI **fails** if total ESLint warnings exceed `736`.
- **Policy on touched files:** Fix `@typescript-eslint/no-unused-vars` opportunistically in any file you modify.
- **Tracked tech debt:** `@typescript-eslint/no-explicit-any` is tracked as existing tech debt and should not be introduced in new code.
- Verify locally before pushing:
  ```bash
  cd apps/backend && npm run lint
  ```

### PQC Security Posture Wording

When describing post-quantum cryptography in documentation, release notes, or customer-facing materials, use accurate, non-overstated terminology:

- **Approved phrasing:** `"quantum-resistant protection for long-lived data"`
- **Avoid:** Claiming blanket "unbreakable" or "full quantum immunity" across all transport/legacy layers. See [pqc-migration.md](file:///v:/Asif/Whatsapp/docs/pqc-migration.md) and [crypto-inventory.md](file:///v:/Asif/Whatsapp/docs/crypto-inventory.md) for algorithm scope.

---

## 5. Staging Environment & Smoke-Test Execution

### Staging Target & Seed Execution

- **Staging URL:** `https://<STAGING_URL>` (replace with your active staging frontend/API base URL, e.g., `https://staging.example.com`).
- **Seed data policy:** Staging must **only** be seeded with synthetic, non-PII records (`+919900000001`..`+919900000005`, `Staging Client 1`..`5`). Never restore production dumps or real client PII into staging.

Run the idempotent staging seed against the staging database (`DATABASE_URL` pointing to staging):

```bash
# Optional: override the default dev/staging seed password ('StagingPass!2026')
export STAGING_SEED_PASSWORD="<strong-staging-password>"

npm run db:seed:staging --workspace=apps/backend
```

This upserts:
- **2 synthetic staff accounts:** `staging.superadmin@example.com` (`Super_Admin`) and `staging.admin@example.com` (`Admin`) with Argon2id-hashed passwords.
- **5 synthetic non-PII clients:** `Staging Client 1`..`5` (`+919900000001`..`+919900000005`) covering `OPTED_IN`, `OPTED_OUT`, and `PENDING` consent states.
- **2 approved WhatsApp templates:** `staging_welcome_utility` (`UTILITY`) and `staging_market_update` (`MARKETING`).

### UI Smoke-Test Checklist (Against Staging)

Execute the following verification steps after deploying and seeding staging:

1. **API Health & Readiness:**
   ```bash
   curl -sf https://<STAGING_URL>/api/v1/health
   ```
   Confirm `status: "ok"` and Postgres + Redis checks report healthy.
2. **Authentication & RBAC:**
   - Open `https://<STAGING_URL>` and sign in as `staging.admin@example.com` (and verify `staging.superadmin@example.com` access).
   - Confirm dashboard loads without console errors or 5xx network responses.
3. **Clients & Consent Visibility:**
   - Navigate to **Clients** and confirm `Staging Client 1`..`5` appear with `+919900000001`..`+919900000005`.
   - Verify consent badges accurately reflect `OPTED_IN`, `OPTED_OUT` (`Staging Client 3`), and `PENDING` (`Staging Client 4`).
4. **Templates & Campaign Draft Preview:**
   - Navigate to **Templates** and confirm `staging_welcome_utility` and `staging_market_update` are listed as `APPROVED`.
   - Create a draft campaign targeting `OPTED_IN` clients and confirm `OPTED_OUT` / `PENDING` clients are excluded from recipient resolution (do **not** dispatch live messages to external numbers).
5. **Observability & Session Cleanup:**
   - Confirm Sentry receives staging events with `reqId` correlation (Section 3) and sign out cleanly.

---

## 6. Security Hardening, Backups & DPDP/GDPR Compliance

### Render Postgres Backup Schedule

- **Automated Daily Snapshots:** Render Managed PostgreSQL performs automated daily logical/physical backups with Point-in-Time Recovery (PITR) enabled on production plans.
- **Retention & RPO/RTO Targets:**
  - **RPO (Recovery Point Objective):** ≤ 15 minutes via WAL archiving / PITR (or ≤ 24 hours for daily snapshot tier).
  - **RTO (Recovery Time Objective):** ≤ 60 minutes for full service restoration to a new Render Postgres instance.
- **Pre-Migration Mandatory Snapshot:** Before running any destructive or schema-altering Prisma migration (`prisma migrate deploy`), trigger an on-demand Render Postgres backup and record the snapshot ID in the change ticket.

### Encrypted-at-Rest PII Backup Access Control

- **Column-Level + Storage-Level Encryption:** Sensitive client PII columns (`whatsapp_number_enc`, `email_enc`, `date_of_birth_enc`) are encrypted at the application layer with hybrid PQC-hardened envelope encryption (providing quantum-resistant protection for long-lived data), in addition to Render's underlying volume encryption at rest.
- **Key Separation:** Database backups do **not** contain the application Key Encryption Keys (`PQC_KEK_CURRENT` / KMS secrets). Restoring a dump without the corresponding KEK leaves encrypted PII columns unreadable.
- **Access Control & Zero-PII Policy:**
  - Production database dumps and Render backup consoles are restricted to `Super_Admin` / designated Infrastructure Operators with MFA enabled.
  - Production dumps must **never** be restored into developer laptops or shared staging environments. Staging must only use synthetic non-PII fixtures (`npm run db:seed:staging`).

### Scratch-DB Restore Drill Procedure (`scripts/backup-restore-drill.sh`)

Run a monthly (and pre-release) backup-and-restore verification drill against an **isolated scratch PostgreSQL database** using [`scripts/backup-restore-drill.sh`](../scripts/backup-restore-drill.sh):

1. Provision an isolated, ephemeral scratch PostgreSQL database (`SCRATCH_DATABASE_URL`) with no network access from public or staging apps.
2. Export connection URIs into the operator shell session (never commit or hardcode credentials):
   ```bash
   export SOURCE_DATABASE_URL="postgresql://<ro_user>:<password>@<prod_host>:5432/<prod_db>?sslmode=require"
   export SCRATCH_DATABASE_URL="postgresql://<scratch_user>:<password>@<scratch_host>:5432/<scratch_db>?sslmode=require"
   ./scripts/backup-restore-drill.sh
   ```
3. Confirm the script completes with `Backup & scratch-DB restore drill PASSED.` and prints non-zero row counts for `users`, `clients`, `whatsapp_consents`, `audit_logs`, `campaigns`, and `message_templates`.
4. Destroy the scratch PostgreSQL database immediately after verification and log the drill date and outcome in the operational audit register.

### DPDP 5–7 Year Financial Legal-Hold vs. Erasure Stance

- **Right-to-Erasure (`POST /api/v1/clients/:id/erasure`):**
  - Immediately anonymizes all personal identifiers on `clients` (`fullName = ERASED_<id>`, `email = ERASED_<id>@deleted.local`, `whatsappNumber = +ERASED_<10-hex>`), scrubs all encrypted and blind-index columns (`*Enc`, `*Hash`, `piiKid`), deletes `client_tags` and `chat_messages`, redacts `message_logs.variable_values`, sets Redis suppression (`consent:suppressed:<id>` for 365 days), and purges queued BullMQ campaign jobs.
- **Right-to-Data-Portability (`GET /api/v1/clients/export`):**
  - Decrypts portable PII fields (`fullName`, `whatsappNumber`, `email`, `dateOfBirth`, `communicationConsent`, `categoryTier`, `preferredLanguage`, `accountStatus`) while stripping internal `*Enc`, `*Hash`, and `piiKid` columns.
- **5–7 Year Financial & Regulatory Legal Hold (SEBI / PMLA / Tax):**
  - Under India's DPDP Act (Section 17 / statutory compliance exemptions) and financial-services recordkeeping mandates (5–7 years for advisory/transaction audit trails), immutable compliance records (`audit_logs`, `whatsapp_consents` opt-out proof, and anonymized `message_logs` delivery metadata) are **retained in anonymized/non-PII form** rather than physically deleted.
  - Because `audit_logs` for erasure events record only the resource ID and non-PII metadata (`DPDP_RIGHT_TO_ERASURE`), regulatory auditability is preserved with zero residual client PII.

### Render CSP / CORS / Cookie Fail-Closed Checklist

Verify all of the following before promoting any production deployment on Render:

- [ ] **Fail-Closed Secrets:** `JWT_SECRET`, `JWT_REFRESH_SECRET`, `COOKIE_SECRET`, and `PQC_KEK_CURRENT` are set to high-entropy production values in Render Environment Groups (no fallback/dev defaults).
- [ ] **Strict CORS (`CORS_ORIGINS`):** Set `CORS_ORIGINS` to the exact production frontend origin(s) (e.g., `https://app.example.com`); never use `*` with `credentials: true`.
- [ ] **Secure Cookies:** Refresh/session cookies use `HttpOnly`, `Secure` (HTTPS-only), and `SameSite=Lax` (or `Strict` / `None` only when cross-site HTTPS is explicitly required and verified).
- [ ] **Content-Security-Policy (CSP) & Helmet:** Production API and frontend responses emit strict `Content-Security-Policy`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, and `Strict-Transport-Security` (HSTS) headers.
- [ ] **TLS / HTTPS Enforcement:** Render custom domains enforce TLS 1.2+ with HTTP-to-HTTPS redirect enabled; Postgres and Redis connections require TLS (`sslmode=require` / `rediss://`).

---

## 7. Complete Environment Variable Matrix

All production secrets must be stored in **Render Environment Groups / Secrets Manager** (never committed to Git). Missing required secrets fail closed at startup.

### Core Runtime, Database & Cache

| Variable | Required | Default / Format | Purpose |
|---|---|---|---|
| `NODE_ENV` | Yes | `production` / `staging` | Runtime environment mode. |
| `PORT` | No | `3000` | HTTP listen port for NestJS backend. |
| `FORCE_HTTPS` | Yes (prod) | `true` | Enforces HTTPS redirects / secure cookie posture behind Render TLS proxy. |
| `LOG_LEVEL` | No | `info` | Pino structured logger threshold (`fatal`, `error`, `warn`, `info`, `debug`, `trace`). |
| `DATABASE_URL` | Yes | `postgresql://...?sslmode=require` | Primary PostgreSQL connection URI (TLS required in production). |
| `REDIS_URL` | Yes | `rediss://...` | Redis connection URI for BullMQ queues, rate limiting, and cache-aside (TLS required in production). |
| `FRONTEND_URL` | Yes | `https://app.<domain>` | Canonical frontend URL used for auth redirects, links, and origin validation. |
| `CORS_ORIGINS` | Yes | Comma-separated origins | Exact allowed CORS origins (never `*` when `credentials: true`). |
| `INTERNAL_API_SECRET` | Yes | 256-bit hex | Shared secret verified by `InternalApiKeyGuard` via `X-Internal-Api-Key` header (also referenced as `INTERNAL_API_KEY` in external integrations). |

### Authentication & JWT (`RS256` + Hybrid PQC)

| Variable | Required | Default / Format | Purpose |
|---|---|---|---|
| `JWT_PRIVATE_KEY` | Yes | Base64-encoded PEM | Active `RS256` private signing key. |
| `JWT_PUBLIC_KEY` | Yes | Base64-encoded PEM | Active `RS256` public verification key. |
| `JWT_KEY_ID` | No | `wt-rs256-v2` | Key ID (`kid`) stamped into issued `RS256` JWT headers. |
| `JWT_PUBLIC_KEY_PREV` | Rotation only | Base64-encoded PEM | Previous `RS256` public key during 7-day dual-verify window (remove after `2026-12-12` cutover). |
| `JWT_KEY_ID_PREV` | Rotation only | `wt-rs256-v1` | Key ID of the previous `RS256` public key during rotation. |
| `JWT_ACCESS_TOKEN_TTL` | No | `900` (15 min) | Access token lifetime in seconds. |
| `JWT_REFRESH_TOKEN_TTL` | No | `604800` (7 days) | Refresh token lifetime in seconds. |

### Post-Quantum Cryptography (`PQC_*` Keys & Flags)

Provides **quantum-resistant protection for long-lived data** (hybrid X25519 + ML-KEM-768 column encryption and hybrid Ed25519 + ML-DSA-65 JWT signing).

| Variable | Required | Default / Format | Purpose |
|---|---|---|---|
| `PQC_COLUMN_ENCRYPTION_ENABLED` | Yes (prod) | `false` (`true` in prod) | Enables hybrid X25519 + ML-KEM-768 + AES-256-GCM column-level PII encryption (`PqcColumnService`). |
| `PQC_KEM_KEY_ID` | Yes if enabled | `wt-kem-v1` | Active KEM key identifier (`kid`) stored in `*Kid` columns (logical active KID). |
| `PQC_KEM_X25519_PUBLIC_KEY` | Yes if enabled | Base64 (32 bytes) | Active X25519 public key for hybrid KEM encapsulation. |
| `PQC_KEM_X25519_PRIVATE_KEY` | Yes if enabled | Base64 (32 bytes) | Active X25519 private key for hybrid KEM decapsulation. |
| `PQC_KEM_MLKEM_PUBLIC_KEY` | Yes if enabled | Base64 (1184 bytes) | Active ML-KEM-768 public key. |
| `PQC_KEM_MLKEM_SECRET_KEY` | Yes if enabled | Base64 (2400 bytes) | Active ML-KEM-768 secret key. |
| `PQC_KEM_KEYS_PREV_JSON` | Rotation only | JSON array | Previous KEM private keys (`[{ kid, x25519PrivateKey, mlKemSecretKey }]`) for zero-downtime decryption of older rows. |
| `PQC_BLIND_INDEX_KEY` | Yes if enabled | Hex (>= 64 chars / 32 bytes) | HMAC-SHA256 key for deterministic blind-index lookups (`whatsappHash`, `emailHash`). |
| `PQC_HYBRID_JWT_ENABLED` | No | `false` (`true` after cutover) | Enables issuing and verifying hybrid Ed25519 + ML-DSA-65 JWTs (`HybridJwtService`). |
| `PQC_HYBRID_JWT_DUAL_VERIFY` | No | `true` | Allows verifying both legacy `RS256` and hybrid PQC JWTs during migration (`false` after `2026-12-12` cutover). |
| `PQC_SIG_KEY_ID` | Yes if hybrid JWT | `wt-sig-v1` | Active hybrid signing key identifier (`kid`). |
| `PQC_SIG_ED25519_PUBLIC_KEY` | Yes if hybrid JWT | Base64 (32 bytes) | Active Ed25519 public verification key. |
| `PQC_SIG_ED25519_PRIVATE_KEY` | Yes if hybrid JWT | Base64 (32 bytes) | Active Ed25519 private signing key. |
| `PQC_SIG_MLDSA_PUBLIC_KEY` | Yes if hybrid JWT | Base64 (1952 bytes) | Active ML-DSA-65 public verification key. |
| `PQC_SIG_MLDSA_SECRET_KEY` | Yes if hybrid JWT | Base64 (4032 bytes) | Active ML-DSA-65 secret signing key. |
| `PQC_SIG_PUBLIC_KEYS_PREV_JSON` | Rotation only | JSON array | Previous hybrid signing public keys (`[{ kid, ed25519PublicKey, mlDsaPublicKey }]`) during rotation grace window. |
| `PQC_DISABLE_DISK_CHAT_BACKUP` | No | `false` (`true` in prod) | Disables plaintext disk chat-storage fallback when PQC column encryption is active. |

### Meta / WhatsApp Cloud API & Observability

| Variable | Required | Default / Format | Purpose |
|---|---|---|---|
| `META_ACCESS_TOKEN` | Yes (live) | Meta System User Token | Bearer token for WhatsApp Cloud API outbound requests. |
| `META_APP_SECRET` | Yes | Hex / Meta App Secret | HMAC-SHA256 secret used by `MetaSignatureGuard` (`X-Hub-Signature-256`). |
| `META_VERIFY_TOKEN` | Yes | High-entropy string | Webhook subscription challenge token (`hub.verify_token`; also referenced as `META_WEBHOOK_VERIFY_TOKEN`). |
| `META_PHONE_NUMBER_ID` | Yes (live) | Numeric ID | WhatsApp Business Phone Number ID. |
| `META_WABA_ID` | Yes (live) | Numeric ID | WhatsApp Business Account ID. |
| `META_MESSAGES_PER_SECOND` | No | `80` | Outbound Meta API rate-limit ceiling per second. |
| `SENTRY_DSN_BACKEND` | Yes (prod) | Sentry DSN URL | Backend Sentry error tracking DSN (falls back to `SENTRY_DSN` if unset). |
| `VITE_SENTRY_DSN` | Yes (prod) | Sentry DSN URL | Frontend Vite build-time Sentry DSN (`apps/frontend`). |

---

## 8. Disaster Recovery (DR) & RPO/RTO

### Recovery Objectives

- **RPO (Recovery Point Objective):** **`<= 24h`** via Render Managed PostgreSQL automated daily backups (and `<= 15m` when Point-in-Time Recovery / WAL archiving is active on production tiers).
- **RTO (Recovery Time Objective):** **`<= 30m`** for full service restoration (Render service redeploy + `pg_restore` from the latest encrypted backup).

### Render Region Failover Procedure

If the primary Render region experiences a prolonged outage:

1. **Provision Secondary Region Infrastructure (from `render.yaml`):**
   - Create a new Render Managed PostgreSQL instance and Render Key Value (Redis) instance in the secondary region.
   - Deploy `wt-whatsapp-backend-production` (and frontend static/web service) in the secondary region using [`render.yaml`](../render.yaml).
2. **Restore Database:**
   - Download the latest verified automated encrypted backup (or PITR snapshot) from the primary region's backup store.
   - Restore into the secondary PostgreSQL instance using `pg_restore --no-owner --no-privileges --clean --if-exists -d "$TARGET_DATABASE_URL" <backup.dump>`.
   - Verify row counts on `users`, `clients`, `whatsapp_consents`, `audit_logs`, `campaigns`, and `message_templates`.
3. **Populate Environment Secrets:**
   - Mirror the production Render Environment Group (`DATABASE_URL`, `REDIS_URL`, `JWT_*`, `PQC_KEM_*`, `PQC_SIG_*`, `PQC_BLIND_INDEX_KEY`, `META_*`, `INTERNAL_API_SECRET`, `SENTRY_DSN_BACKEND`) into the secondary region services.
   - **Critical:** Encrypted PII columns cannot be decrypted without the exact `PQC_KEM_*` keys matching each row's `piiKid`.
4. **Cutover & Smoke Verify:**
   - Verify `GET /api/v1/health` returns `200 OK` (`"status": "healthy"`).
   - Update DNS / custom domain CNAMEs to point to the secondary region Render service and update the Meta Webhook callback URL if the API hostname changed.

---

## 9. Key Rotation & Compromise Procedures

### Key Rotation Calendar

| Key / Secret | Cadence | Scheduled Cutover / Notes |
|---|---|---|
| **`RS256` v1 (`wt-rs256-v1`) Removal** | **One-time cutover** | **`2026-12-12`** — Disable `PQC_HYBRID_JWT_DUAL_VERIFY=false` (once all clients hold hybrid tokens) and remove `JWT_PUBLIC_KEY_PREV` / `JWT_KEY_ID_PREV` (`wt-rs256-v1`). |
| `JWT_PRIVATE_KEY` / `JWT_PUBLIC_KEY` (`RS256`) | Every 90 days (while active) | Keep `JWT_PUBLIC_KEY_PREV` active for 7 days (`JWT_REFRESH_TOKEN_TTL=604800s`), then remove. |
| `PQC_SIG_*` (Hybrid Ed25519 + ML-DSA-65) | Every 90 days | Increment `PQC_SIG_KEY_ID` (e.g., `wt-sig-v1` → `wt-sig-v2`) and place old public keys in `PQC_SIG_PUBLIC_KEYS_PREV_JSON` for 7 days. |
| `PQC_KEM_*` (Hybrid X25519 + ML-KEM-768) | Every 180 days | Increment `PQC_KEM_KEY_ID` (e.g., `wt-kem-v1` → `wt-kem-v2`), move old private keys into `PQC_KEM_KEYS_PREV_JSON`, then re-encrypt rows via `pqc-backfill.ts`. |
| `PQC_BLIND_INDEX_KEY` | Every 180 days (or on compromise) | Requires re-computing blind-index hashes across `clients` (`--reindex-blind-indexes`). |
| `META_ACCESS_TOKEN` / `META_APP_SECRET` / `META_VERIFY_TOKEN` | Every 90 days | Zero-downtime swap (procedure below). |
| `INTERNAL_API_SECRET` | Every 90 days | Swap simultaneously in backend and n8n/internal callers. |

### WhatsApp Token / App Secret Rotation (Zero-Downtime)

1. **`META_ACCESS_TOKEN`:** Generate a new System User token in Meta Business Manager with `whatsapp_business_messaging` and `whatsapp_business_management` permissions. Update `META_ACCESS_TOKEN` in Render Environment Variables and trigger a rolling restart. Revoke the old token only after confirming outbound sends succeed.
2. **`META_APP_SECRET`:** During a low-traffic window, rotate the App Secret in Meta App Dashboard → Settings → Basic, immediately update `META_APP_SECRET` in Render Environment Variables, and trigger a rolling restart so `MetaSignatureGuard` validates `X-Hub-Signature-256` against the new secret.
3. **`META_VERIFY_TOKEN` (`META_WEBHOOK_VERIFY_TOKEN`):** Generate a new high-entropy token (`openssl rand -hex 32`), update `META_VERIFY_TOKEN` in Render, restart the backend, and re-verify the webhook subscription in Meta App Dashboard → WhatsApp → Configuration.

### PQC Key Compromise Procedure

If any PQC key (`PQC_KEM_*`, `PQC_SIG_*`, or `PQC_BLIND_INDEX_KEY`) is suspected compromised:

1. **Rotate KEM Keys (`PQC_KEM_*`) for Long-Lived PII:**
   - Generate a new X25519 + ML-KEM-768 keypair and increment `PQC_KEM_KEY_ID` (e.g., `wt-kem-v1` → `wt-kem-v2`).
   - Move the outgoing private key into `PQC_KEM_KEYS_PREV_JSON` temporarily so existing rows can still be decrypted during re-encryption.
   - Deploy the updated environment variables to Render.
2. **Rotate Signing Keys (`PQC_SIG_*`) & Blind Index Key (`PQC_BLIND_INDEX_KEY`):**
   - Generate a new Ed25519 + ML-DSA-65 keypair and increment `PQC_SIG_KEY_ID` (e.g., `wt-sig-v1` → `wt-sig-v2`). Do **not** retain a compromised signing key in `PQC_SIG_PUBLIC_KEYS_PREV_JSON` (force immediate session re-authentication).
   - Generate a new 32+ byte hex `PQC_BLIND_INDEX_KEY` (`openssl rand -hex 32`).
3. **Re-Encrypt Long-Lived PII Columns & Re-Index Blind Indexes:**
   - Run the idempotent backfill script ([`apps/backend/scripts/pqc-backfill.ts`](../apps/backend/scripts/pqc-backfill.ts)) to re-encrypt long-lived PII columns with **quantum-resistant protection for long-lived data** and recompute blind indexes:
     ```bash
     cd apps/backend
     npx ts-node --project tsconfig.json -r tsconfig-paths/register scripts/pqc-backfill.ts --batch-size=100 --reindex-blind-indexes
     ```
   - Verify round-trip decryption succeeds and all rows now reference the new `PQC_KEM_KEY_ID`.
4. **Purge Compromised Key Material:**
   - Remove the compromised key entry from `PQC_KEM_KEYS_PREV_JSON` and restart the backend.
   - Audit `audit_logs` and Sentry for unauthorized access during the exposure window.

---

## 10. Incident Response Checklist & Release/Rollback Reference

### Incident Response Checklist

1. **Detect & Acknowledge (0–5 min):**
   - Confirm alert in `#ops-alerts` / Sentry / BetterStack (`GET /api/v1/health`).
   - Assign an Incident Commander (IC) and open an incident thread.
2. **Triage & Scope (5–15 min):**
   - Correlate Sentry `reqId` tags with Pino logs in Render.
   - Check Postgres connectivity, Redis `INFO memory` / `evicted_keys`, and BullMQ queue depth / oldest job age.
3. **Contain & Mitigate (15–30 min):**
   - If caused by a recent deployment, execute an immediate rollback per [`docs/release-and-rollback.md`](file:///v:/Asif/Whatsapp/docs/release-and-rollback.md).
   - If caused by credential/key exposure, execute Section 9 rotation/compromise procedures immediately.
   - If caused by outbound Meta/campaign flood, pause BullMQ campaign workers or scale concurrency down.
4. **Recover & Verify:**
   - Confirm `GET /api/v1/health` returns `200 OK`, error rate drops below `< 1%`, and BullMQ backlog drains.
5. **Post-Incident Review:**
   - Write a blameless postmortem within 48 hours covering timeline, root cause, RPO/RTO impact, and preventive action items.

### Release & Rollback Reference

- See [`docs/release-and-rollback.md`](file:///v:/Asif/Whatsapp/docs/release-and-rollback.md) for deployment promotion gates, pre-migration snapshot rules, and Render rollback procedures.



