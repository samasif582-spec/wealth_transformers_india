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


