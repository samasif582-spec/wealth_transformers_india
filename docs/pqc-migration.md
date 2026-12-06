# Post-Quantum Cryptography (PQC) Rollout & Key Rotation Runbook

> **Security Objective:** Provide **quantum-resistant protection for long-lived data** (HNI client PII, TOTP MFA seeds, and WhatsApp chat archives) alongside strong classical cryptography using a **hybrid everywhere** architecture (`X25519 + ML-KEM-768` and `Ed25519 + ML-DSA-65`). All cryptography executes locally via `@noble/post-quantum` (`0.7.1`), `argon2` (`0.45.2`), and Node.js `crypto`.

---

## 1. Environment Variable Matrix

All PQC private keys and HMAC keys live **strictly in environment variables / Render Secrets Manager** — never in PostgreSQL or Git.

| Variable | Format | Exact Size | Purpose |
|---|---|---|---|
| `PQC_COLUMN_ENCRYPTION_ENABLED` | `'true'` / `'false'` | boolean | Enables hybrid `X25519 + ML-KEM-768` + `AES-256-GCM` column encryption (fails closed if keys missing) |
| `PQC_KEM_KEY_ID` | UTF-8 string | `<= 64` chars (e.g. `wt-kem-v1`) | Active KEM `kid` stored per encrypted row |
| `PQC_KEM_X25519_PUBLIC_KEY` | base64 | 32 B raw (44 chars) | Active X25519 public key |
| `PQC_KEM_X25519_PRIVATE_KEY` | base64 | 32 B raw (44 chars) | Active X25519 private key |
| `PQC_KEM_MLKEM_PUBLIC_KEY` | base64 | 1,184 B raw (~1,580 chars) | Active `ML-KEM-768` encapsulation key (FIPS 203) |
| `PQC_KEM_MLKEM_SECRET_KEY` | base64 | 2,400 B raw (3,200 chars) | Active `ML-KEM-768` decapsulation key (FIPS 203) |
| `PQC_KEM_KEYS_PREV_JSON` | JSON array | `[{ kid, x25519PrivateKey, mlKemSecretKey }]` | Previous KEM private keys for zero-downtime decryption during rotation |
| `PQC_BLIND_INDEX_KEY` | hex | `>= 32` B (`>= 64` hex chars) | HMAC-SHA-256 key for deterministic E.164 phone (`whatsapp_number_hash`) & email (`email_hash`) blind indexes |
| `PQC_HYBRID_JWT_ENABLED` | `'true'` / `'false'` | boolean | Issues `Ed25519 + ML-DSA-65` hybrid JWTs when `'true'` (dual-verify with `RS256` always active) |
| `PQC_SIG_KEY_ID` | UTF-8 string | `<= 64` chars (e.g. `wt-sig-v1`) | Active signing `kid` in hybrid JWT header |
| `PQC_SIG_ED25519_PUBLIC_KEY` | base64 | 32 B raw (44 chars) | Active Ed25519 verify key |
| `PQC_SIG_ED25519_PRIVATE_KEY` | base64 | 32 B raw (44 chars) | Active Ed25519 signing key |
| `PQC_SIG_MLDSA_PUBLIC_KEY` | base64 | 1,952 B raw (~2,604 chars) | Active `ML-DSA-65` verify key (FIPS 204) |
| `PQC_SIG_MLDSA_SECRET_KEY` | base64 | 4,032 B raw (5,376 chars) | Active `ML-DSA-65` signing key (FIPS 204) |
| `PQC_SIG_PUBLIC_KEYS_PREV_JSON` | JSON array | `[{ kid, ed25519PublicKey, mlDsaPublicKey }]` | Previous hybrid public keys during 7-day dual-verify window |
| `JWT_KEY_ID` / `JWT_KEY_ID_PREV` | string | e.g. `wt-rs256-v2` / `wt-rs256-v1` | Classical `RS256` active & dual-verify `kid` |
| `JWT_PUBLIC_KEY_PREV` | base64 PEM | 2048-bit RSA public key | Classical `RS256` dual-verify key for active sessions |

---

## 2. Measured Benchmarks (`apps/backend/scripts/pqc-benchmark.ts`)

Measured locally on Node.js (`v22.18.0`) using `@noble/post-quantum@0.7.1`:

| Operation / Artifact | Classical Baseline (`RS256`) | Hybrid PQC (`X25519+ML-KEM-768` / `Ed25519+ML-DSA-65`) | Impact & Notes |
|---|---|---|---|
| **Column Envelope Encrypt** | N/A (plaintext) | **2.164 ms/op** | Runs on PII/TOTP writes & backfill; negligible per-request cost |
| **Column Envelope Decrypt** | N/A (plaintext) | **1.680 ms/op** | Only on explicit PII/TOTP decrypt paths |
| **BYTEA Row Growth** | ~15–20 B plaintext | **1,718 B** JSON envelope (~1.72 KB overhead + plaintext) | ~3.5 KB per row when 2 PII fields are encrypted; ~1.7 KB for short fields |
| **JWT Sign** | **0.732 ms/op** | **11.330 ms/op** | Only on login & 15m/60m token refresh |
| **JWT Verify** | **0.083 ms/op** | **2.771 ms/op** | ~2.7 ms per authenticated API call |
| **JWT Token Size** | **521 B** | **4,705 B** (~4.6 KB) | **Header/SSE Impact:** 4.7 KB exceeds default 4 KB proxy/header limits; apply `large_client_header_buffers 4 16k;` on TLS-terminating Nginx/edge and replace SSE `?token=` query-param JWTs with short-lived single-use opaque tickets (256-bit CSPRNG, single redemption, ~60s TTL) **before** enabling `PQC_HYBRID_JWT_ENABLED=true`. Also note: if authenticated QPS grows >10x, re-benchmark `ML-DSA-65` verify (~2.77 ms) and consider short-TTL caching of `(kid, sha256(token))` verification results (do not cache unverified tokens). |

---

## 3. Feature-Flag Rollout Order & Dual-Verify Windows

1. **RS256 Rotation Cleanup (Calendar-Critical — `2026-12-12`):**
   - `wt-rs256-v2` was deployed on **`2026-12-05`**.
   - On **`2026-12-12`** (+7 days = 1 full `JWT_REFRESH_TOKEN_TTL`), remove `JWT_PUBLIC_KEY_PREV` and `JWT_KEY_ID_PREV` (`wt-rs256-v1`) from Render Environment Variables, restart `wt-backend`, and record the revocation in `docs/secret-rotation.md`.
2. **Step 1 — Schema & Migrations (`prisma migrate deploy`):**
   - Already wired into `apps/backend/Dockerfile.prod` `CMD`. Deploy migrations `202612060001_phase3_pqc_column_encryption` and `202612060002_ws1_query_indexes`.
3. **Step 2 — Provision KEM & Blind-Index Keys + Enable Column Encryption:**
   - Set `PQC_KEM_*`, `PQC_BLIND_INDEX_KEY`, and `PQC_COLUMN_ENCRYPTION_ENABLED=true` in Render. New writes immediately populate `_enc`, `_kid`, and E.164 `_hash` columns.
4. **Step 3 — Run Batched Backfill & E.164 Blind-Index Verification:**
   ```bash
   # Dry-run first
   npx ts-node --project apps/backend/tsconfig.json -r tsconfig-paths/register apps/backend/scripts/pqc-backfill.ts --batch-size=100 --dry-run
   # Live backfill
   npx ts-node --project apps/backend/tsconfig.json -r tsconfig-paths/register apps/backend/scripts/pqc-backfill.ts --batch-size=100
   # One-time E.164 blind-index reindex (if any pre-E.164 hashes exist)
   npx ts-node --project apps/backend/tsconfig.json -r tsconfig-paths/register apps/backend/scripts/pqc-backfill.ts --batch-size=100 --reindex-blind-indexes
   ```
   Verify 100% coverage & zero unique-index conflicts in PostgreSQL:
   ```sql
   SELECT COUNT(*) AS total_clients, COUNT(whatsapp_number_hash) AS indexed_clients FROM clients;
   -- Expect total_clients = indexed_clients and clients_whatsapp_number_hash_key intact
   ```
5. **Step 4 — Enable Hybrid JWTs (`PQC_HYBRID_JWT_ENABLED=true`):**
   - **Hard Prerequisites:** (a) Set `FRONTEND_URL` / `CORS_ORIGINS` in Render env (CSRF allowlist fails closed with `403` if empty in production); (b) configure `large_client_header_buffers 4 16k;` on TLS termination and replace SSE `?token=` JWTs with 256-bit single-use opaque tickets (~60s TTL).
   - Set `PQC_SIG_*` keys and `PQC_HYBRID_JWT_ENABLED=true`. `AuthService` and `JwtAuthGuard` dual-verify both `RS256` and `Ed25519+ML-DSA-65` for 7 days (`604800s`) so existing sessions migrate seamlessly.

---

## 4. Key Rotation Procedures

- **KEM Key Rotation (`wt-kem-v1` → `wt-kem-v2`):**
  1. Move current `wt-kem-v1` private keys into `PQC_KEM_KEYS_PREV_JSON`.
  2. Set `PQC_KEM_KEY_ID=wt-kem-v2` and the new `PQC_KEM_*` keypair.
  3. Deploy; all existing `wt-kem-v1` rows continue decrypting via `PQC_KEM_KEYS_PREV_JSON`. Re-encrypt legacy rows to `wt-kem-v2` in batches before retiring `wt-kem-v1`.
- **Hybrid Signing Key Rotation (`wt-sig-v1` → `wt-sig-v2`):**
  1. Append `wt-sig-v1` public keys to `PQC_SIG_PUBLIC_KEYS_PREV_JSON`.
  2. Set `PQC_SIG_KEY_ID=wt-sig-v2` and the new `PQC_SIG_*` keypair.
  3. Wait 7 days (+1 refresh TTL), then remove `wt-sig-v1` from `PQC_SIG_PUBLIC_KEYS_PREV_JSON`.
- **Blind-Index Key Rotation:**
  - Update `PQC_BLIND_INDEX_KEY` during a maintenance window and immediately re-run `scripts/pqc-backfill.ts --reindex-blind-indexes`.

---

## 5. Rollback Procedures

- **Phase 4 (Session Cookies):** Revert `auth.controller.ts` / `auth.store.ts` if needed; `POST /auth/refresh` retains body fallback during transition.
- **Phase 3 (Hybrid JWT):** Set `PQC_HYBRID_JWT_ENABLED=false` (keeps `PQC_SIG_PUBLIC_KEYS_PREV_JSON` active for 7 days while issuing `RS256`).
- **Phase 3 (Column Encryption):** Set `PQC_COLUMN_ENCRYPTION_ENABLED=false`; if schema rollback is required, execute `apps/backend/prisma/migrations/202612060001_phase3_pqc_column_encryption/rollback.sql`.

---

## 6. Residual Risks
1. **SSE Query-Param JWT (`?token=`):** Hybrid JWTs are ~4.7 KB; migrating SSE auth to short-lived single-use opaque tickets eliminates both URL log exposure and proxy query-string length limits.
2. **Transitional Plaintext PII Columns & Trigram Indexes:** Plaintext `whatsapp_number` / `email` columns remain populated alongside `_enc` / `_hash` until backfill is verified in production; once dropped, `pg_trgm` plaintext indexes must be removed and lookups routed strictly through blind indexes.
3. **Production Nginx OpenSSL Gate:** Public TLS `X25519MLKEM768` depends on either Cloudflare edge PQ termination (Option A) or an OpenSSL >= 3.5 Nginx build (Option B).
