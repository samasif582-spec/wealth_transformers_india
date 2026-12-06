# Meta WhatsApp Cloud API Webhook Setup & Status Lifecycle

## Why Ticks Stay at Single Check (`SENT`) When Webhooks Are Misconfigured
Per the Meta WhatsApp Cloud API specification:
- `POST /{phone_number_id}/messages` returning `200 OK` only means Meta **accepted** the request into its queue and issued a `wamid`.
- There is **no** polling endpoint for message delivery or read receipts.
- All `sent`, `delivered`, `read`, and `failed` updates arrive asynchronously via your webhook endpoint (`POST /api/v1/webhooks/meta`).
- `delivered` arrives only after the recipient's device confirms receipt (offline devices remain `sent`).
- `read` arrives only if the recipient has **Read Receipts** enabled in WhatsApp privacy settings; otherwise the message remains `delivered` indefinitely.
- Meta retains status callbacks for ~30 days.

## Meta App Dashboard Verification Checklist
1. Open **Meta for Developers** → your App → **WhatsApp** → **Configuration**.
2. Under **Webhook**, verify **Callback URL** points to `https://<your-backend-domain>/api/v1/webhooks/meta` and **Verify Token** matches `META_WEBHOOK_VERIFY_TOKEN`.
3. Click **Manage** next to **Webhook fields** and ensure **`messages`** (version `v22.0` or active Graph API version) is **Subscribed**.
   - The `messages` field carries **both** inbound customer messages (`value.messages[]`) and outbound delivery/read status callbacks (`value.statuses[]`).
4. Ensure `META_APP_SECRET` in your backend environment matches the App Secret in **App Settings → Basic** so `X-Hub-Signature-256` verification succeeds (`MetaSignatureGuard`).
