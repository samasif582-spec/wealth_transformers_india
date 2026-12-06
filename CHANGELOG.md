# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.0.0] - 2026-12-06

### Added

#### Post-Quantum Cryptography (PQC) & Data Protection
- **Quantum-resistant protection for long-lived data** using hybrid cryptographic primitives:
  - **ML-KEM-768** key encapsulation and AES-256-GCM envelope encryption for sensitive PII columns (`PqcColumnService`).
  - **ML-DSA-65** post-quantum digital signatures alongside Ed25519/JWT for hybrid authentication tokens (`HybridJwtService`).
  - **HMAC-SHA256** blind indexes for deterministic equality lookups on encrypted fields without exposing plaintext.
- Enforced server-side-only PQC boundary: `@noble/post-quantum`, `ml_kem768`, and `ml_dsa65` are strictly excluded from frontend browser bundles (verified by `scripts/check-bundle-budget.mjs`).

#### WhatsApp Tick Parity & Delivery Observability
- Added `message_status_events` table and Prisma migration (`202612060004_message_status_events`) to persist granular delivery lifecycle timestamps (`sent`, `delivered`, `read`, `failed`).
- Implemented slim SSE status event streaming (`ChatEventsService`) for real-time tick updates without full message payload re-fetches.
- Added **Message Info** popover in `apps/frontend/src/routes/messages/MessageBubble.tsx` displaying per-message status timestamps and delivery diagnostics.
- Added Meta Cloud API error mapping (`apps/backend/src/webhooks/meta-error-mapper.ts` and `apps/frontend/src/routes/messages/meta-errors.ts`) for human-readable failure reasons.
- Extended `apps/mock-whatsapp-server` (`WA-Sim`) to simulate full message status lifecycle transitions (`sent` → `delivered` → `read` / `failed`).

#### Performance & Concurrency Hardening (WS1–WS10)
- **WS1 (Query Audit & Indexing)**: Added targeted PostgreSQL composite indexes (`202612060002_ws1_query_indexes`) and eliminated N+1 query patterns across hot paths (`docs/ws1-query-audit.md`).
- **WS2 (Redis Cache-Aside)**: Added Redis cache-aside caching for non-sensitive aggregate queries and dashboard metrics.
- **WS3–WS10 (Concurrency, Locking & Pooling)**:
  - Optimistic locking (`version` column, `202612060003_ws6_optimistic_locking`) to prevent lost updates under concurrent writes.
  - BullMQ worker rate limiting, automatic failed-job cleanup, and ambiguous timeout reconciliation.
  - Keep-alive HTTP/webhook connection pools and O(1) engine indexing in `WA-Sim`.
  - Streaming XLSX/CSV contact import with batched database writes, elevated import timeouts, and cold auth-refresh skip to prevent import stalls.
  - Campaign PDF/Excel exports with full recipient logs and template image previews.

#### Production Readiness (Phases A–F)
- **Phase A (Green Baseline & DB Baselining)**:
  - Unified ESLint 10 flat configuration (`eslint.config.mjs`) with enforced warning ceiling (`--max-warnings=754`) and 0 errors.
  - Configured Vitest for frontend unit testing (`apps/frontend/vitest.config.ts`) alongside backend Jest suites.
  - Documented PostgreSQL/Prisma `P3005` baselining and `migrate deploy` procedures in `docs/db-baselining.md`.
- **Phase B (Observability & Graceful Shutdown)**:
  - Structured JSON logging via `pino` (`apps/backend/src/common/logging/pino-config.ts`) with AsyncLocalStorage `reqId` correlation (`request-context.ts`).
  - Sentry error tracking with `reqId` tagging across backend and frontend.
  - Deep health check endpoints (`/health`, `/health/ready`) covering PostgreSQL, Redis, and queue readiness.
  - 4-stage graceful `SIGTERM` shutdown (`GracefulShutdownService`) draining HTTP, SSE, BullMQ workers, and database/Redis connections.
  - Added `docs/production-runbook.md` covering health checks, alert thresholds, `SIGTERM` verification, and Sentry triage.
- **Phase C (CI/CD & Containerization)**:
  - Added GitHub Actions CI (`.github/workflows/ci.yml`) and Staging/Production Deploy (`.github/workflows/deploy.yml`) workflows with scoped destructive-migration guard.
  - Configured `render.yaml` for Render staging and production services with `preDeployCommand: npx prisma migrate deploy`.
  - Pinned production Dockerfiles (`apps/backend/Dockerfile.prod`, `apps/mock-whatsapp-server/Dockerfile`) with workspace-nested `node_modules` merging and `.dockerignore`.
  - Added sanitized staging seed (`apps/backend/prisma/seed.staging.ts`) containing zero real client PII.
- **Phase D (Security Hardening & DPDP Compliance)**:
  - Added automated penetration-testing probe suite (`apps/backend/src/__tests__/security-pentest.spec.ts`) and `@Throttle` coverage audit (`throttler-audit.spec.ts`).
  - Hardened Nginx security headers (`nginx/nginx.prod.conf`) and fail-closed CORS/CSP/cookie policies.
  - Implemented DPDP data export and erasure workflows with 5–7 year financial legal-hold safeguards (`dpdp-privacy.spec.ts`).
  - Added scratch-DB backup and restore verification drill (`scripts/backup-restore-drill.sh`).
- **Phase E (Load Testing, E2E & Bundle Budgets)**:
  - Added k6 load test scripts (`tests/load/api-200-users.js`, `broadcast-1000.js`, `sse-500-connections.js`).
  - Added Playwright Chromium E2E critical-flow suite (`e2e/critical-flows.spec.ts`, `playwright.config.ts`) and scheduled CI workflow (`.github/workflows/e2e.yml`).
  - Enforced frontend bundle size budgets via `scripts/check-bundle-budget.mjs` and documented thresholds in `docs/performance-budgets.md`.
- **Phase F (Release Engineering)**:
  - Established `CHANGELOG.md` and `docs/release-and-rollback.md` with forward-only migration rollback policy and Phase A–F Go/No-Go release gates.

### Security
- Resolved all `npm audit` vulnerabilities (0 high/critical and 0 total vulnerabilities via dependency overrides in `package.json`).
- Enforced strict rate limiting (`@Throttle`) across auth, client, campaign, and webhook controllers.
