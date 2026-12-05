# PHASE 0 — CRYPTOGRAPHIC INVENTORY (`v:/Asif/Whatsapp`)

> **Goal:** Quantum-resistant confidentiality for long-lived data plus strong classical security ("hybrid everywhere": classical + NIST FIPS 203/204 PQC). No custom math; all cryptography runs locally via vetted primitives (`@noble/post-quantum`, `argon2`, OpenSSL 3.5+ / Node 24.5.0+).

## 1. Runtime & Package Dependencies
- **Node.js Runtime**:
  - `.nvmrc`: `20`
  - `package.json:8-10`: `"engines": { "node": ">=20.0.0" }`
  - Local environment: `v22.18.0`
  - Dockerfiles (`apps/backend/Dockerfile.prod:2,30`, `apps/mock-whatsapp-server/Dockerfile:1`, `whatsapp/Dockerfile:1`): `node:20-alpine`
  - **Runtime Correction (OpenSSL 3.5 / Native PQC TLS)**: Native PQC TLS (`X25519MLKEM768`, RFC 10024) arrived with bundled OpenSSL 3.5 in **Node 24.5.0** and **Node 22.20.0** (earlier Node 20 / 22.18 builds do *not* include OpenSSL 3.5). As part of **Phase 1**, `apps/backend/Dockerfile.prod` will be bumped from `node:20-alpine` to `node:24-alpine` (or `node:22.20+`), while app-layer code using `@noble/post-quantum` remains **Node 20+ compatible** so Phases 2–3 are not runtime-blocked.
- **Crypto / Security-Relevant Dependencies**:
  - `apps/backend/package.json`: `@nestjs/jwt` (`^10.2.0`), `passport-jwt` (`^4.0.1`), `bcrypt` (`^5.1.1`), `speakeasy` (`^2.0.0`), `helmet` (`^7.1.0`), `ioredis` (`^5.3.2`), `@aws-sdk/client-s3` (`^3.540.0`), `@aws-sdk/s3-request-presigner` (`^3.540.0`), `undici` (`^7.30.5`), `uuid` (`^9.0.1`).
  - `apps/frontend/package.json`: `axios` (`^1.6.8`), `idb-keyval` (`^6.3.0`), `zustand` (`^4.5.2`).
  - `whatsapp/package.json`: `express` (`^4.21.2`), `ws` (`^8.23.0`), `dotenv` (`^17.2.3`).
  - **Not yet installed (deferred to Phases 2–3 with pinned exact versions):** `@noble/post-quantum`, `argon2`.

---

## 2. Cryptographic Inventory Table

### A. Asymmetric & JWT Cryptography
| File & Line | Algorithm / Primitive | Purpose | Data Sensitivity | Shelf Life & HNDL Risk | Recommended PQC / Hybrid Replacement |
|---|---|---|---|---|---|
| `apps/backend/src/auth/auth.module.ts`, `auth.service.ts:75-101`, `strategies/jwt.strategy.ts` | **RSA-2048 (`RS256`)** via `@nestjs/jwt` & `passport-jwt` | **Signature / Session**: Signs & verifies access JWTs (TTL 900s, or 3600s in `render.yaml:28-29`) and refresh JWTs (TTL 604800s / 7d). *(Task A already added fail-closed key loading + `kid` dual-verify window.)* | **High** (Admin / Super_Admin auth claims `{sub, role, jti}`) | **Short** (15m–7d). Low HNDL risk for past tokens, but **high forgery risk** once CRQC breaks RSA-2048 | **Phase 3 — Hybrid Signatures**: Issue dual-signed / hybrid **Ed25519 + ML-DSA-65 (FIPS 204)** tokens using `@noble/post-quantum` behind feature flag & `kid` dual-verify window |
| `apps/backend/src/auth/strategies/jwt.strategy.ts:20` | **JWT in URL query string** (`req.query.token`) | **Session** (SSE `/clients/events?token=...` from `apps/frontend/src/routes/messages/index.tsx:419`) | **High** (Bearer access JWT exposed in URL/proxy logs) | **Short** (15m–1h) + **5+ yr proxy/access log retention** | Replace query-param JWT with short-lived single-use opaque ticket (256-bit CSPRNG) or `fetch()` + `Authorization` header SSE |

### B. Password Hashing & MFA
| File & Line | Algorithm / Primitive | Purpose | Data Sensitivity | Shelf Life & HNDL Risk | Recommended PQC / Hybrid Replacement |
|---|---|---|---|---|---|
| `apps/backend/src/auth/auth.constants.ts:1`, `auth.service.ts:126,254,308,331`, `users/users.service.ts:98,136`, `prisma/seed.ts:52` | **bcrypt** (cost factor `12`) | **Hashing**: Operator password hashing (`passwordHash`) and refresh token hashing (`refreshTokenHash`) | **Critical** (Admin credentials, session tokens) | **5+ years** (passwords reused/long-lived). **FLAGGED HNDL / offline-crack risk** if DB backup leaked | **Phase 2/3**: Migrate passwords to **Argon2id** (`m=64MiB, t=3, p=1`, pinned `argon2`) on next login; hash high-entropy refresh tokens with **SHA-256** (bcrypt truncates at 72 bytes) |
| `apps/backend/src/auth/auth.service.ts:185-190,416-452` | **TOTP (HMAC-SHA1)** via `speakeasy` (160-bit base32 seed) | **MFA / Auth**: 6-digit TOTP verification | **Critical** (MFA seed) | **5+ years** (static until user resets MFA). **FLAGGED HNDL** — currently stored **plaintext** in DB | **Phase 2 — Envelope Encryption**: Keep HMAC-SHA1/SHA-256 TOTP (symmetric, quantum-safe), and encrypt `users.totpSecret` at rest using **AES-256-GCM** + **X25519 + ML-KEM-768** wrapped DEK |

### C. Symmetric Encryption, MACs, Hashing & Randomness
| File & Line | Algorithm / Primitive | Purpose | Data Sensitivity | Shelf Life & HNDL Risk | Recommended PQC / Hybrid Replacement |
|---|---|---|---|---|---|
| *Missing across codebase* | **AES / GCM / CBC** | **At-Rest Encryption**: **MISSING** (`users.totpSecret`, client PII email/phone/DOB, and `apps/backend/data/chats/` are plaintext at app layer) | **Critical / High** (Client PII, HNI financial/wealth WhatsApp messages, TOTP secrets) | **5–7+ years** (`data_retention_clients_years=7`, `data_retention_messages_years=5`). **FLAGGED HNDL** | **Phase 2**: Versioned ciphertext envelopes (`v1`), **AES-256-GCM** with AAD bound to `table:rowId`, DEKs wrapped via hybrid **X25519 + ML-KEM-768** (`@noble/post-quantum`) with `kid` |
| `apps/backend/src/webhooks/guards/meta-signature.guard.ts:39-45` | **HMAC-SHA256** + `crypto.timingSafeEqual` | **Signature / Integrity**: Verifies Meta `X-Hub-Signature-256` webhook payloads *(Task A removed hardcoded fallback)* | **High** (Webhook authenticity, opt-out/delivery state) | **Transient** | **Quantum-safe** (HMAC-SHA256 provides >=128-bit PQ security) |
| `apps/mock-whatsapp-server/src/webhook-dispatcher.ts:19-20`, `whatsapp/server/webhooks.ts:12-27` | **HMAC-SHA256** + `crypto.timingSafeEqual` | **Signature / Integrity**: Signs & verifies emulated webhook payloads | **Low / Dev** | **Transient** | Quantum-safe; keep HMAC-SHA256 |
| `apps/backend/src/common/guards/internal-api-key.guard.ts` | SHA-256 + `crypto.timingSafeEqual` | **Auth**: Internal n8n-to-backend `X-Internal-Api-Key` check *(Task A fixed length-leak & removed fallback)* | **High** | **Long-lived static secret** | Quantum-safe constant-time check |
| `apps/backend/src/campaigns/campaigns.service.ts:571-572`, `automation/*.ts` | **SHA-256** (`crypto.createHash('sha256')`) | **Hashing**: Deterministic idempotency keys | **Low** | **Short** (24h Redis TTL) | **Quantum-safe** |
| `whatsapp/server/engine.ts:625` | **SHA-256** *(upgraded from SHA-1 in Task A)* | **Hashing**: Cache key for externalizing `data:image/` URLs | **Low** | **Transient** | **Done in Task A** |
| Multiple services (`n8n-lifecycle.service.ts`, `llm-reply.service.ts`, `clients.service.ts`, `campaign.worker.ts`, `webhooks.service.ts`) | `crypto.randomUUID()` | **CSPRNG IDs**: Job IDs, audit IDs, mock WAMIDs, chat/media IDs | **Low** | **5+ years** (in AuditLog/DB) | Quantum-safe (122 bits OS CSPRNG entropy) |

### D. Transport (TLS / Nginx / Redis), Security Headers (Helmet) & Browser Storage
| File & Line | Mechanism / Config | Purpose | Data Sensitivity | Shelf Life & HNDL Risk | Recommended PQC / Hybrid Replacement |
|---|---|---|---|---|---|
| `nginx/nginx.prod.conf:57-71` | **TLSv1.2 & TLSv1.3** with classical `ECDHE` ciphers | **Transport**: Public HTTPS termination for API & client PII/messages | **Critical** (Credentials, JWTs, HNI client PII, WhatsApp messages) | **5–7+ years**. **FLAGGED HNDL — CRITICAL**: Classical `ECDHE` is vulnerable to Harvest-Now-Decrypt-Later | **Phase 1**: Pre-check `nginx -V` OpenSSL version in prod image; configure `TLSv1.3` + `ssl_ecdh_curve X25519MLKEM768:X25519;` if OpenSSL >= 3.5 (else document Cloudflare edge PQ termination / OpenSSL 3.5 nginx build fallback) |
| `nginx/nginx.dev.conf:26` | **HTTP (port 80, no TLS)** | **Transport** (Local dev) | **Low** (Dev only) | N/A | Keep for local dev only |
| `apps/backend/src/queue/queue.constants.ts:37`, `redis/redis.service.ts` | `ioredis` (`rediss://` optional) | **Transport**: BullMQ & Redis session/lockout state *(Task A removed hardcoded password fallback)* | **High** | **Short–Medium** (hours–365d) | **Phase 1**: Enforce `rediss://` + `rejectUnauthorized: true` in production |
| `apps/backend/src/main.ts:45-69`, `nginx/nginx.prod.conf:74-80` | **Helmet v7.1.0** + Nginx security headers | **Browser Hardening** | **High** | N/A | Good baseline |
| `apps/frontend/src/stores/auth.store.ts:16-17,42,66-67` | **`localStorage` (`wt_auth_session`)** storing `accessToken` & `refreshToken` | **Session Storage** | **Critical** (7d refresh token + access token) | **7 days** (XSS exfiltration risk) | **Phase 3**: Move `refreshToken` to `httpOnly; Secure; SameSite=Strict` cookie and keep `accessToken` in memory |
| `apps/frontend/src/routes/messages/chat-cache.ts:1,23,52,71` | **`localStorage` (`wt:msgs:*`) + IndexedDB (`idb-keyval`)** | **Client-Side Cache**: Caches client chat messages unencrypted | **High** (Client WhatsApp PII & conversations) | **Persistent** until cleared | Avoid caching sensitive PII in `localStorage`; clear on logout |

### E. Hardcoded Fallback Keys / Secrets (Resolved in Task A)
- **Resolved in Task A** (see `docs/secret-rotation.md`): Removed hardcoded fallbacks in `internal-api-key.guard.ts`, `meta-signature.guard.ts`, `redis.service.ts`, `jwt.strategy.ts`, `auth.module.ts`, `meta-messages.adapter.ts`, `whatsapp/server/config.ts`, and `apps/mock-whatsapp-server/src/store.ts`; rotated `.env` secrets with CSPRNG; verified `.env` was never committed to Git history.

---

## 3. Summary of 5+ Year HNDL Priority Items
1. **Transport Key Exchange (`nginx/nginx.prod.conf:57-71`)**: Classical `ECDHE` protects 5–7+ year HNI client PII & WhatsApp conversations in transit → **Priority 1 (Phase 1)**: Hybrid `X25519MLKEM768` over TLS 1.3 (pending `nginx -V` OpenSSL >= 3.5 pre-check) + Node 24.5.0+ (`node:24-alpine`) runtime bump.
2. **Missing At-Rest Encryption (`users.totpSecret`, client PII, `apps/backend/data/chats/`)**: Long-lived data is plaintext at the app layer → **Priority 1 (Phase 2)**: Versioned `AES-256-GCM` envelopes with `table:rowId` AAD + hybrid `X25519 + ML-KEM-768` DEK wrapping.
3. **Password Hashing (`bcrypt` cost 12)**: Long-lived admin credentials → **Priority 2 (Phase 2/3)**: Migrate to `Argon2id` + `SHA-256` for refresh token digests.
4. **JWT & Session Hardening (`RS256` + `localStorage`)**: → **Priority 2 (Phase 3)**: Hybrid `Ed25519 + ML-DSA-65` JWT signatures with `kid` dual-verify window + `httpOnly` refresh cookie.
