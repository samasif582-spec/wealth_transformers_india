# CRYPTOGRAPHIC BILL OF MATERIALS (CBOM) & INVENTORY (`v:/Asif/Whatsapp`)

> **Goal:** Quantum-resistant confidentiality for long-lived data plus strong classical security ("hybrid everywhere": classical + NIST FIPS 203/204 PQC). All cryptography runs locally via vetted primitives (`@noble/post-quantum 0.7.1`, `argon2 0.45.2`, Node.js `crypto` / OpenSSL 3.5+).

## 1. Runtime & Package Dependencies
- **Node.js Runtime**:
  - `.nvmrc`: `20`
  - `package.json`: `"engines": { "node": ">=20.0.0" }`
  - `apps/backend/Dockerfile.prod`: `node:24-alpine` (bundled OpenSSL 3.5+ supporting native `X25519MLKEM768` TLS 1.3; app-layer `@noble/post-quantum` remains Node 20+ compatible).
- **Verified Crypto / Security Dependencies (`apps/backend/package.json`)**:
  - `@noble/post-quantum`: `0.7.1` (pinned exact — NIST FIPS 203 `ML-KEM-768` & NIST FIPS 204 `ML-DSA-65`)
  - `argon2`: `0.45.2` (pinned exact — Argon2id password hashing)
  - `@nestjs/jwt` (`^10.2.0`), `passport-jwt` (`^4.0.1`), `bcrypt` (`^5.1.1` legacy verify-only migration), `speakeasy` (`^2.0.0`), `helmet` (`^7.1.0`), `ioredis` (`^5.3.2`), `@aws-sdk/client-s3` (`^3.540.0`), `@aws-sdk/s3-request-presigner` (`^3.540.0`), `undici` (`^7.30.5`), `uuid` (`^9.0.1`).
  - `apps/frontend/package.json`: `axios` (`^1.6.8`), `idb-keyval` (`^6.3.0`), `zustand` (`^4.5.2`).
  - `whatsapp/package.json`: `express` (`^4.21.2`), `ws` (`^8.23.0`), `dotenv` (`^17.2.3`).

---

## 2. Cryptographic Inventory Table (Phases 1–5 Verified)

### A. Asymmetric & JWT Cryptography
| Component / File | Algorithm / Primitive | Purpose | Data Sensitivity | Status |
|---|---|---|---|---|
| `apps/backend/src/auth/hybrid-jwt.service.ts`, `auth.service.ts`, `guards/jwt-auth.guard.ts` | **Ed25519 + ML-DSA-65 (FIPS 204)** (`@noble/post-quantum 0.7.1`) | **Hybrid JWT Signatures**: Dual-signed access/refresh JWTs (`alg: "Ed25519+ML-DSA-65"`, `kid` rotation via `PQC_SIG_PUBLIC_KEYS_PREV_JSON` with startup key-length validation: 32B Ed25519, 1952B ML-DSA-65). | **High** (Admin / Super_Admin auth claims `{sub, role, jti}`) | **Implemented (Phase 3)** — feature-flagged (`PQC_HYBRID_JWT_ENABLED`) with `RS256` dual-verify fallback (`PQC_HYBRID_JWT_DUAL_VERIFY`). |
| `apps/backend/src/auth/auth.module.ts`, `strategies/jwt.strategy.ts` | **RSA-2048 (`RS256`)** via `@nestjs/jwt` & `passport-jwt` | **Legacy / Dual-Verify JWT**: Fail-closed `JWT_PUBLIC_KEY` + `kid` rotation (`JWT_PUBLIC_KEY_PREV`). | **High** | **Hardened (Phase 3)** — `Authorization: Bearer` header only (`?token=` query-param extraction removed). |
| `apps/backend/src/clients/chat-events.service.ts`, `clients.controller.ts` | **256-bit CSPRNG Opaque Ticket** (`crypto.randomBytes(32)`) | **SSE Auth**: Short-lived single-use Redis-backed ticket (`POST /clients/events/ticket` -> `GET /clients/events?ticket=...`). | **High** | **Implemented (Phase 1)** — replaces JWT in URL query strings. |

### B. Password Hashing & MFA
| Component / File | Algorithm / Primitive | Purpose | Data Sensitivity | Status |
|---|---|---|---|---|
| `apps/backend/src/crypto/password-hash.ts`, `auth.service.ts`, `users.service.ts` | **Argon2id** (`argon2 0.45.2`, `m=64MiB, t=3, p=1`) + **SHA-256** | **Password & Refresh Token Hashing**: New/migrated passwords hashed with Argon2id (transparently upgrades legacy bcrypt cost 12 on login). Refresh tokens hashed with **SHA-256** (avoids bcrypt 72-byte truncation). | **Critical** (Admin credentials, 7d refresh tokens) | **Implemented (Phase 2/3)** |
| `apps/backend/src/auth/auth.service.ts` | **TOTP (HMAC-SHA1)** via `speakeasy` + **Hybrid Envelope Encryption** | **MFA**: 6-digit TOTP verification; `users.totpSecretEnc` encrypted at rest via `PqcColumnService` (`users:<id>` AAD). | **Critical** (MFA seed) | **Implemented (Phase 2/3)** |

### C. Symmetric Encryption, MACs, Blind Indexes & Randomness
| Component / File | Algorithm / Primitive | Purpose | Data Sensitivity | Status |
|---|---|---|---|---|
| `apps/backend/src/crypto/pqc.ts`, `pqc-column.service.ts` | **X25519 + ML-KEM-768 (FIPS 203)** -> **HKDF-SHA-256** -> **AES-256-GCM** | **Column-Level Envelope Encryption**: Versioned (`v1`) hybrid KEM wrapping 256-bit AES-GCM keys with mandatory AAD (`table:rowId`). Supports `kid` rotation via `PQC_KEM_KEYS_PREV_JSON` with fail-closed key-length validation (32B X25519, 2400B ML-KEM-768). | **Critical / High** (`users.totpSecretEnc`, `clients.whatsappNumberEnc`, `clients.emailEnc`, `clients.dateOfBirthEnc`, chat storage) | **Implemented (Phase 2)** |
| `apps/backend/src/crypto/pqc-column.service.ts`, `clients.service.ts`, `webhooks.service.ts` | **HMAC-SHA-256** (`PQC_BLIND_INDEX_KEY`, >=32 bytes) | **Blind Indexes**: Deterministic equality lookups (`emailHash`, `whatsappNumberHash` with E.164 normalization via `libphonenumber-js`) without exposing plaintext PII; wiped on `eraseClient()`. | **High** (PII lookup keys) | **Implemented (Phase 2)** |
| `apps/backend/src/webhooks/guards/meta-signature.guard.ts`, `common/guards/internal-api-key.guard.ts` | **HMAC-SHA-256** / **SHA-256** + `crypto.timingSafeEqual` | **Webhook & Internal API Auth**: Constant-time verification of Meta `X-Hub-Signature-256` and n8n `X-Internal-Api-Key`. | **High** | **Quantum-safe** |
| `apps/backend/src/campaigns/campaigns.service.ts`, `whatsapp/server/engine.ts` | **SHA-256** (`crypto.createHash('sha256')`) | **Idempotency & Media Cache Keys**: Deterministic deduplication and asset hashing. | **Low** | **Quantum-safe** |
| Backend services | `crypto.randomUUID()` / `crypto.randomBytes()` | **CSPRNG IDs & Nonces**: Job IDs, audit IDs, WAMIDs, GCM IVs. | **Low** | **Quantum-safe** |

### D. Transport (TLS / Nginx / Redis), Security Headers & Browser Storage
| Component / File | Mechanism / Config | Purpose | Data Sensitivity | Status |
|---|---|---|---|---|
| `nginx/nginx.prod.conf` | **TLSv1.3** (`X25519MLKEM768:X25519`) + **TLSv1.2** fallback | **Public Transport**: Hybrid PQC key exchange when OpenSSL >= 3.5; HSTS & security headers. | **Critical** | **Configured (Phase 1)** |
| `docker-compose.prod.yml` | **Redis 7** (`--maxmemory-policy noeviction`, AOF) + **PQC/CORS env vars** | **Session/Denylist/BullMQ Store**: `noeviction` prevents silent eviction of JWT denylists, lockouts, and BullMQ jobs. | **High** | **Hardened (Phase 4)** |
| `apps/backend/src/queue/queue.constants.ts`, `redis/redis.service.ts` | `ioredis` (`rediss://` + `rejectUnauthorized: true` in prod) | **Redis Transport**: Encrypted Redis connections in production. | **High** | **Hardened (Phase 1)** |
| `apps/backend/src/main.ts` | **Helmet** + strict `isAllowedCorsOrigin` | **HTTP Perimeter**: Strict origin allowlist (`CORS_ORIGINS` / `FRONTEND_URL`). | **High** | **Hardened (Phase 1)** |
| `apps/frontend/src/stores/auth.store.ts`, `routes/messages/chat-cache.ts` | **In-memory `accessToken` + `httpOnly` refresh cookie**; PII cache cleared on logout | **Browser Session & Cache**: Prevents XSS exfiltration of 7d refresh tokens and stale PII retention. | **Critical / High** | **Hardened (Phase 1/3)** |

---

## 3. Verification & KAT Coverage
- `apps/backend/src/crypto/pqc.spec.ts`: NIST ACVP FIPS 203 (`ML-KEM-768` keyGen, encapDecap) & FIPS 204 (`ML-DSA-65` keyGen, deterministic sigGen/sigVer KAT), hybrid KEM/AES-GCM tamper & AAD tests, hybrid Ed25519+ML-DSA-65 tamper tests, Argon2id & SHA-256 refresh token tests.
- `apps/backend/src/crypto/pqc-phase3.spec.ts`: `PqcColumnService` & `HybridJwtService` key rotation and fail-closed tests.
- `apps/backend/src/crypto/pqc-runtime-security.spec.ts`: Runtime integration tests for `AuthService` + `JwtAuthGuard` (`HybridJwtService` + `totpSecretEnc`), `ClientsService` (PQC encrypt/decrypt, E.164 blind index, `eraseClient()`), `WebhooksService` blind-index lookup, and rotated key-length fail-closed validation.
