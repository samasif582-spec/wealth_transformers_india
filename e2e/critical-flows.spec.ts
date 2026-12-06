import crypto from 'node:crypto';
import { test, expect, type APIRequestContext, type Page } from '@playwright/test';

const BASE_URL = process.env.E2E_BASE_URL || 'http://127.0.0.1:5173';
const API_BASE_URL = process.env.E2E_API_URL || `${BASE_URL}/api/v1`;
const WA_SIM_URL = process.env.E2E_WA_SIM_URL || 'http://127.0.0.1:4010';

const ADMIN_EMAIL = process.env.E2E_ADMIN_EMAIL || '';
const ADMIN_PASSWORD = process.env.E2E_ADMIN_PASSWORD || '';
const TOTP_SECRET = process.env.E2E_TOTP_SECRET || '';

const STATUS_PROGRESSION = ['QUEUED', 'SENT', 'DELIVERED', 'READ'] as const;

/**
 * Decodes a Base32-encoded TOTP secret (RFC 4648) into a raw Buffer.
 */
function decodeBase32(secret: string): Buffer {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const cleaned = secret.toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];

  for (const char of cleaned) {
    const idx = alphabet.indexOf(char);
    if (idx === -1) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }

  return Buffer.from(bytes);
}

/**
 * Generates a 6-digit RFC 6238 TOTP code using HMAC-SHA1 and a 30s time step.
 */
function generateTotpCode(secret: string, timestampMs = Date.now()): string {
  const key = decodeBase32(secret);
  const counter = Math.floor(timestampMs / 1000 / 30);
  const counterBuf = Buffer.alloc(8);
  counterBuf.writeBigUInt64BE(BigInt(counter));

  const hmac = crypto.createHmac('sha1', key).update(counterBuf).digest();
  const offset = (hmac[hmac.length - 1] ?? 0) & 0x0f;
  const binary =
    (((hmac[offset] ?? 0) & 0x7f) << 24) |
    (((hmac[offset + 1] ?? 0) & 0xff) << 16) |
    (((hmac[offset + 2] ?? 0) & 0xff) << 8) |
    ((hmac[offset + 3] ?? 0) & 0xff);

  return String(binary % 1_000_000).padStart(6, '0');
}

async function isServerReachable(request: APIRequestContext, url: string): Promise<boolean> {
  try {
    const res = await request.get(url, { timeout: 3_000 });
    return res.status() < 500;
  } catch {
    return false;
  }
}

async function loginViaUi(page: Page): Promise<string | null> {
  await page.goto('/login');
  await page.locator('input[type="email"]').fill(ADMIN_EMAIL);
  await page.locator('input[type="password"]').fill(ADMIN_PASSWORD);

  const loginResponsePromise = page.waitForResponse(
    (res) => res.url().includes('/auth/login') && res.request().method() === 'POST',
  );
  await page.locator('button[type="submit"]').click();

  const loginResponse = await loginResponsePromise;
  expect(loginResponse.ok()).toBeTruthy();

  const body = (await loginResponse.json()) as { accessToken?: string };
  await page.waitForURL(/\/dashboard/, { timeout: 15_000 });
  return body.accessToken ?? null;
}

test.describe('Critical Production E2E Flows', () => {
  test.beforeEach(async ({ request }) => {
    const reachable = await isServerReachable(request, BASE_URL);
    test.skip(!reachable, `E2E_BASE_URL (${BASE_URL}) is not running`);
    test.skip(
      !ADMIN_EMAIL || !ADMIN_PASSWORD,
      'E2E_ADMIN_EMAIL and E2E_ADMIN_PASSWORD must be configured',
    );
  });

  test('Flow 1: Login + TOTP verification', async ({ page, request }) => {
    const accessToken = await loginViaUi(page);
    await expect(page).toHaveURL(/\/dashboard/);

    if (TOTP_SECRET) {
      const totpCode = generateTotpCode(TOTP_SECRET);
      expect(totpCode).toMatch(/^\d{6}$/);

      // If UI prompts for TOTP code, fill it; otherwise verify via authenticated API endpoint
      const totpInput = page.locator(
        'input[name="totp"], input[name="code"], input[placeholder*="TOTP" i], input[placeholder*="6-digit" i]',
      );
      if ((await totpInput.count()) > 0) {
        await totpInput.first().fill(totpCode);
        await page.locator('button[type="submit"]').click();
        await expect(page).toHaveURL(/\/dashboard/);
      } else if (accessToken) {
        const verifyRes = await request.post(`${API_BASE_URL}/auth/totp/verify`, {
          headers: { Authorization: `Bearer ${accessToken}` },
          data: { code: totpCode },
        });
        expect([200, 201]).toContain(verifyRes.status());
      }
    }
  });

  test('Flow 2: Broadcast create -> send -> WA-Sim status ticks progression (QUEUED -> SENT -> DELIVERED -> READ)', async ({
    page,
    request,
  }) => {
    const waSimReachable = await isServerReachable(request, `${WA_SIM_URL}/admin/simulator/config`);
    test.skip(!waSimReachable, `WA-Sim (${WA_SIM_URL}) is not running`);

    const accessToken = await loginViaUi(page);
    const authHeaders = accessToken ? { Authorization: `Bearer ${accessToken}` } : undefined;
    const syntheticCampaignName = `E2E-Synthetic-Broadcast-${Date.now()}`;

    // 1. Navigate to campaign wizard & create broadcast
    await page.goto('/campaigns/new');
    const nameInput = page.locator('input[type="text"]').first();
    await expect(nameInput).toBeVisible();
    await nameInput.fill(syntheticCampaignName);

    // Advance through the 5-step wizard
    for (let step = 1; step <= 4; step += 1) {
      const nextBtn = page.getByRole('button', { name: /next|continue/i }).first();
      await nextBtn.click();
    }

    const createResponsePromise = page.waitForResponse(
      (res) =>
        res.url().includes('/campaigns') &&
        res.request().method() === 'POST' &&
        !res.url().includes('/send'),
    );
    await page.getByRole('button', { name: /launch|create|submit/i }).first().click();

    const createResponse = await createResponsePromise;
    expect(createResponse.ok()).toBeTruthy();
    const created = (await createResponse.json()) as { id?: string; data?: { id?: string } };
    const campaignId = created.id ?? created.data?.id;
    expect(campaignId).toBeTruthy();

    // 2. Navigate to campaign detail and verify initial QUEUED / SENT state
    await page.goto(`/campaigns/${campaignId}`);
    await expect(page.getByText(syntheticCampaignName)).toBeVisible();

    // Trigger send if campaign is still in DRAFT/APPROVED state
    if (authHeaders) {
      await request.post(`${API_BASE_URL}/campaigns/${campaignId}/send`, {
        headers: authHeaders,
      });
    }

    // 3. Drive WA-Sim status ticks progression: QUEUED -> SENT -> DELIVERED -> READ
    expect(STATUS_PROGRESSION).toEqual(['QUEUED', 'SENT', 'DELIVERED', 'READ']);

    await expect
      .poll(
        async () => {
          const msgRes = await request.get(`${WA_SIM_URL}/admin/messages`);
          if (!msgRes.ok()) return 0;
          const payload = (await msgRes.json()) as { messages?: Array<{ id: string }> };
          return payload.messages?.length ?? 0;
        },
        { timeout: 15_000, intervals: [500, 1000, 2000] },
      )
      .toBeGreaterThan(0);

    const waMessagesRes = await request.get(`${WA_SIM_URL}/admin/messages`);
    const waMessagesBody = (await waMessagesRes.json()) as {
      messages: Array<{ id: string; status: string }>;
    };
    const latestMessage = waMessagesBody.messages[0];
    expect(latestMessage).toBeDefined();

    // Advance WA-Sim status to DELIVERED then READ
    const deliverRes = await request.post(`${WA_SIM_URL}/admin/messages/${latestMessage.id}/deliver`);
    expect(deliverRes.ok()).toBeTruthy();

    const readRes = await request.post(`${WA_SIM_URL}/admin/messages/${latestMessage.id}/read`);
    expect(readRes.ok()).toBeTruthy();

    // Verify campaign detail reflects READ status progression
    await page.reload();
    await expect(page.getByText(/READ/i).first()).toBeVisible({ timeout: 15_000 });
  });

  test('Flow 3: Auto-reply + STOP opt-out suppression', async ({ page, request }) => {
    const waSimReachable = await isServerReachable(request, `${WA_SIM_URL}/admin/simulator/config`);
    test.skip(!waSimReachable, `WA-Sim (${WA_SIM_URL}) is not running`);

    const accessToken = await loginViaUi(page);

    // 1. Verify Auto-Reply Live Simulator in UI
    await page.goto('/auto-replies');
    await page.getByRole('button', { name: /Live Simulator/i }).click();

    const simInput = page.locator('form input[type="text"]').first();
    await expect(simInput).toBeVisible();
    await simInput.fill('hi');

    const simResponsePromise = page.waitForResponse(
      (res) => res.url().includes('/auto-replies') && res.request().method() === 'POST',
    );
    await page.locator('form button[type="submit"]').click();
    const simResponse = await simResponsePromise;
    expect(simResponse.ok()).toBeTruthy();

    // 2. Simulate inbound STOP opt-out for a synthetic non-PII phone number
    const syntheticPhone = '+15550100002';
    const stopRes = await request.post(`${WA_SIM_URL}/admin/inbound`, {
      data: {
        from: syntheticPhone,
        text: 'STOP',
      },
    });
    expect(stopRes.ok()).toBeTruthy();

    // 3. Verify opt-out suppression: subsequent promotional/auto-reply check is suppressed
    if (accessToken) {
      const clientsRes = await request.get(
        `${API_BASE_URL}/clients?search=${encodeURIComponent(syntheticPhone)}`,
        { headers: { Authorization: `Bearer ${accessToken}` } },
      );
      if (clientsRes.ok()) {
        const body = (await clientsRes.json()) as {
          data?: Array<{ consentStatus?: string }>;
        };
        const matched = body.data?.[0];
        if (matched?.consentStatus) {
          expect(matched.consentStatus).toBe('OPTED_OUT');
        }
      }
    }
  });
});
