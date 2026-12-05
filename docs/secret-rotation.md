# Secret Rotation & Hardening Runbook

**Completed:** 2026-12-05  
**Scope:** Task A — P0 Security Fixes (pre-PQC)

---

## 1. Git History & `.gitignore` Audit
- Checked Git history across all commits (`git log --all --oneline -- .env apps/backend/.env apps/frontend/.env whatsapp/.env`): **no `.env` file was ever committed to Git**.
- Confirmed `.gitignore` excludes `.env`, `*.env`, `.env.local`, `.env.production`, and allows only `.env.example` (which contains placeholders only, no live secrets).

---

## 2. Hardcoded Fallbacks Removed (Fail-Closed)
All predictable fallback secrets were removed so missing environment variables fail closed at startup:
- `apps/backend/src/common/guards/internal-api-key.guard.ts` (requires `INTERNAL_API_SECRET`)
- `apps/backend/src/webhooks/guards/meta-signature.guard.ts` (requires `META_APP_SECRET`)
- `apps/backend/src/redis/redis.service.ts` (requires `REDIS_URL` or `REDIS_PASSWORD`)
- `apps/backend/src/auth/auth.module.ts` & `apps/backend/src/auth/strategies/jwt.strategy.ts` (requires `JWT_PUBLIC_KEY` and `JWT_PRIVATE_KEY`)
- `apps/backend/src/templates/meta-messages.adapter.ts` (requires `WA_SIM_API_KEY` or `META_ACCESS_TOKEN`)
- `whatsapp/server/config.ts` & `apps/mock-whatsapp-server/src/store.ts` (requires `EMULATOR_WEBHOOK_SECRET` / `META_APP_SECRET` in production)
- `whatsapp/server/engine.ts`: replaced `SHA-1` media cache hash with `SHA-256`.

---

## 3. Rotated Secrets & Storage Locations
All secrets below were regenerated locally using Node.js `crypto` CSPRNG (`256-bit` / `2048-bit` RSA) and **must be mirrored in your production secret stores** (Render Environment Groups / Secrets Manager):

| Secret | Rotation Method | Where Stored | Dual-Verify / Grace Window |
|---|---|---|---|
| `JWT_PRIVATE_KEY` / `JWT_PUBLIC_KEY` | New 2048-bit RSA keypair (`kid: wt-rs256-v2`) | Local `.env` (gitignored) & Render Env Vars | **`JWT_PUBLIC_KEY_PREV` (`kid: wt-rs256-v1`)** kept active for **7 days** (1 refresh token TTL) |
| `META_APP_SECRET` | 256-bit CSPRNG hex *(or live Meta App Secret in `meta` mode)* | Local `.env` & Render Env Vars | Update simultaneously in WA-Sim & Backend (or Meta App Dashboard) |
| `INTERNAL_API_SECRET` | 256-bit CSPRNG hex | Local `.env` & Render Env Vars | Update simultaneously in n8n (if used) & Backend |
| `N8N_ENCRYPTION_KEY` | **256-bit (32-byte / 64-hex-char)** CSPRNG hex (required by n8n AES-256) | Local `.env` & Render Env Vars | Re-encrypt existing n8n credentials before swapping (`n8n export:credentials --all --decrypted` with old key → update `N8N_ENCRYPTION_KEY` → `n8n import:credentials`) |
| `REDIS_PASSWORD` | 192-bit CSPRNG hex | Local `.env` & Render Key Value / Upstash | Immediate |
| `EMULATOR_WEBHOOK_SECRET` | 256-bit CSPRNG hex | `whatsapp/.env` & Render WA-Sim Env Vars | Update simultaneously with `META_APP_SECRET` |

---

## 4. Revocation Timeline
1. **Day 0 (Now):** Deploy new `JWT_PRIVATE_KEY`, `JWT_PUBLIC_KEY`, `JWT_KEY_ID=wt-rs256-v2`, `JWT_PUBLIC_KEY_PREV` (old public key), and `JWT_KEY_ID_PREV=wt-rs256-v1` to Render. Existing user sessions continue authenticating seamlessly.
2. **Day 7 (+1 Refresh Token TTL = `604800s`):** Remove `JWT_PUBLIC_KEY_PREV` and `JWT_KEY_ID_PREV` from Render Environment Variables and restart the backend so all `wt-rs256-v1` keys are permanently revoked.
