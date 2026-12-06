# Release & Rollback Guide

This document defines the Semantic Versioning release workflow, forward-only rollback procedure, and Go/No-Go release checklist for `wt-whatsapp-platform`.

---

## 1. Semver Tagging & Release-Note Flow

This repository follows [Semantic Versioning 2.0.0](https://semver.org/spec/v2.0.0.html) (`vMAJOR.MINOR.PATCH`, initial production release `v1.0.0`) and [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

### Release Steps

1. **Verify the release branch is green**:
   - Ensure all Phase A–F Go/No-Go gates (Section 3) pass on the target commit on `main`.
   - Confirm `package.json` `"version"` matches the target release version (e.g., `"1.0.0"`).
   - Confirm `CHANGELOG.md` has a finalized section for the version (e.g., `## [1.0.0] - YYYY-MM-DD`).

2. **Create an annotated Git tag**:
   ```bash
   git checkout main
   git pull origin main
   git tag -a v1.0.0 -m "Release v1.0.0"
   git push origin v1.0.0
   ```
   > [!IMPORTANT]
   > Always use **annotated tags** (`git tag -a`), never lightweight tags, so tagger metadata, timestamp, and release message are recorded in Git history.

3. **Publish the GitHub Release**:
   - Using GitHub CLI:
     ```bash
     gh release create v1.0.0 \
       --title "v1.0.0" \
       --notes-file <(awk '/^## \[1\.0\.0\]/{flag=1; next} /^## \[/{flag=0} flag' CHANGELOG.md)
     ```
   - Or via the GitHub UI (**Releases → Draft a new release**): select tag `v1.0.0`, title `v1.0.0`, and paste the corresponding section from `CHANGELOG.md`.

4. **CI/CD Promotion Flow**:
   - Pushes/PRs to `feat/ws2-redis-cache-aside` and `main` trigger `.github/workflows/ci.yml` (lint, Prisma validate/generate, destructive-migration guard, typecheck, Jest, Vitest, builds, bundle budget, `npm audit`).
   - On `CI` completion with `success`, `.github/workflows/deploy.yml` triggers:
     - `deploy-staging` for `feat/ws2-redis-cache-aside`
     - `deploy-production` for `main`
   - Render executes `preDeployCommand: npx prisma migrate deploy` (`render.yaml`) and `apps/backend/Dockerfile.prod` runs `npx prisma migrate deploy` on container startup.

---

## 2. Forward-Only Rollback Procedure

### Core Policy: `prisma migrate` Is Forward-Only

- **NEVER** run `npx prisma migrate reset` in staging or production.
- **NEVER** run `npx prisma db push` in staging or production (see `docs/db-baselining.md`).
- **NEVER** run destructive SQL migrations (`DROP TABLE`, `DROP COLUMN`, `TRUNCATE`) in production without an approved migration plan, verified backup, and maintenance sign-off. `.github/workflows/ci.yml` enforces a scoped destructive-migration guard on all newly added or modified `migration.sql` files.
- **NEVER** edit or delete already-applied migration directories or manually delete rows from `_prisma_migrations` in production.

### Application Rollback (Code / Docker Image)

When a deployment causes elevated 5xx rates, failed health checks (`/health/ready`), or functional regressions:

1. **Immediate Rollback via Render (Fastest — < 2 minutes)**:
   - Open the Render Dashboard for `wt-whatsapp-backend-production` (and frontend/worker services if applicable).
   - Select the previous known-good deploy and click **Rollback to this deploy** (re-deploys the prior immutable Docker image / commit).
   - Verify `/health` and `/health/ready` return `200 OK` and check Sentry / `pino` logs by `reqId`.

2. **Git Revert Rollback (Source-of-Truth)**:
   - If the bad commit must be backed out of `main`:
     ```bash
     git checkout main
     git pull origin main
     git revert <bad-commit-sha>
     git push origin main
     ```
   - CI runs all gates and `.github/workflows/deploy.yml` redeploys the reverted state cleanly.

### Database Remediation When Schema Was Changed

Because `prisma migrate` is **forward-only**:

- **Case A — Backward-compatible (expand-only) migration**:
  Additive columns/tables/indexes (e.g., nullable columns, new tables such as `message_status_events`) are safe when rolling back the application image to the previous version. Simply roll back the application code/image; no database rollback is needed.
- **Case B — Schema or data regression requires a DB fix**:
  Author and test a **new forward migration** (`npx prisma migrate dev --name fix_<issue>` locally, committed to Git) and deploy it via `npx prisma migrate deploy`.
- **Case C — Catastrophic data corruption**:
  Restore from Render PostgreSQL automated backup / Point-In-Time Recovery (PITR) into a new instance, verify using the procedure in `scripts/backup-restore-drill.sh` and `docs/production-runbook.md` Section 6, and cut over `DATABASE_URL`.

---

## 3. Go/No-Go Release Checklist (Phase A–F Gates)

All gates below must be **GO** before tagging `v1.0.0` or promoting to `main` / production.

| Gate | Phase | Verification Command / Reference | Target / Pass Criterion | Status |
| --- | --- | --- | --- | --- |
| **CI Pipeline** | C | `.github/workflows/ci.yml` | All jobs green on release commit | [ ] |
| **Backend Unit & Integration Tests** | A, D | `cd apps/backend && npx jest` | **39+ Jest suites** passing, 0 skipped/weakened assertions | [ ] |
| **Frontend Unit Tests** | A | `cd apps/frontend && npm test` | **3 Vitest suites** passing | [ ] |
| **Lint & Warning Ceiling** | A | `npm run lint -- --max-warnings=754` | **0 ESLint errors**, warnings <= 754 | [ ] |
| **Typecheck & Builds** | A, C | `cd apps/backend && npx tsc --noEmit && npm run build` & `cd apps/frontend && npm run build` | Backend & frontend builds succeed with 0 errors | [ ] |
| **Dependency Security Audit** | C | `npm audit --audit-level=high` | **0 high/critical vulnerabilities** (0 total vulns) | [ ] |
| **Frontend Bundle Budget** | E | `npm run test:budget` (`scripts/check-bundle-budget.mjs`) | Main JS <= 300 kB raw / <= 100 kB gzip, CSS <= 120 kB raw, largest lazy JS <= 500 kB raw, **0 PQC tokens** in client bundle | [ ] |
| **Prisma Schema & Migration Guard** | A, C | `cd apps/backend && npx prisma validate` + CI migration guard | Schema valid; 0 unapproved destructive SQL statements (`DROP TABLE`, `DROP COLUMN`, `TRUNCATE`) | [ ] |
| **Pentest, Throttler & DPDP Suites** | D | `security-pentest.spec.ts`, `throttler-audit.spec.ts`, `dpdp-privacy.spec.ts` | All security probes, rate-limit coverage, and DPDP export/erasure tests passing | [ ] |
| **Nginx / CSP / CORS Fail-Closed** | D | `nginx/nginx.prod.conf` & `docs/production-runbook.md` §6 | Security headers, strict CSP, CORS allowlist, and secure cookies verified | [ ] |
| **Observability & Graceful Shutdown** | B | `logging-and-sentry.spec.ts`, `health-and-shutdown.spec.ts` | Structured `pino` logs with `reqId`, Sentry correlation, `/health/ready`, 4-stage `SIGTERM` verified | [ ] |
| **Staging Smoke-Test Checklist** | B, C | `docs/production-runbook.md` §5 (`seed.staging.ts`) | Staging seeded (0 real PII), login/TOTP, tick parity, SSE, exports, and Sentry `reqId` verified | [ ] |
| **Load & E2E Suites** | E | `tests/load/*.js` (k6) & `.github/workflows/e2e.yml` (`npx playwright test`) | k6 thresholds met; Playwright Chromium critical flows passing | [ ] |
| **Backup & Restore Drill** | D | `scripts/backup-restore-drill.sh` | Scratch-DB backup/restore drill completed and verified | [ ] |
| **Release Artifacts** | F | `CHANGELOG.md` + `git tag -a v1.0.0` | `CHANGELOG.md` finalized, annotated tag pushed, GitHub Release drafted | [ ] |
