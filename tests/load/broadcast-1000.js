import http from 'k6/http';
import { check, sleep } from 'k6';
import { Trend, Gauge, Rate } from 'k6/metrics';

/**
 * k6 Load Test: Create + Dispatch Broadcast to 1,000 Queued Recipients & Poll Completion
 *
 * Flow:
 *   1. setup(): Authenticate once and resolve an APPROVED template ID (via TEMPLATE_ID or GET /templates).
 *   2. default():
 *      - POST /api/v1/campaigns (creates campaign and resolves audience)
 *      - POST /api/v1/campaigns/:id/dispatch (or /approve if PENDING_APPROVAL)
 *      - Poll GET /api/v1/health (BullMQ depth) and GET /api/v1/campaigns/:id until terminal status or timeout.
 *
 * Usage:
 *   k6 run -e BASE_URL=http://localhost:3000 -e ACCESS_TOKEN=<jwt> -e TEMPLATE_ID=<uuid> tests/load/broadcast-1000.js
 */

const BASE_URL = (__ENV.BASE_URL || 'http://localhost:3000').replace(/\/+$/, '');
const API_PREFIX = `${BASE_URL}/api/v1`;
const EXPECTED_RECIPIENTS = Number(__ENV.EXPECTED_RECIPIENTS || 1000);
const POLL_INTERVAL_SEC = Number(__ENV.POLL_INTERVAL_SEC || 2);
const POLL_TIMEOUT_SEC = Number(__ENV.POLL_TIMEOUT_SEC || 180);

const broadcastCompletionMs = new Trend('broadcast_completion_ms', true);
const bullmqWaitingDepth = new Gauge('bullmq_waiting_depth');
const bullmqActiveDepth = new Gauge('bullmq_active_depth');
const bullmqFailedDepth = new Gauge('bullmq_failed_depth');
const broadcastCompleted = new Rate('broadcast_completed');

const TERMINAL_STATUSES = new Set(['COMPLETED', 'PARTIAL_FAILURE', 'FAILED', 'CANCELLED']);

export const options = {
  scenarios: {
    broadcast_dispatch: {
      executor: 'per-vu-iterations',
      vus: 1,
      iterations: 1,
      maxDuration: `${POLL_TIMEOUT_SEC + 60}s`,
    },
  },
  thresholds: {
    http_req_failed: ['rate<0.01'],
    broadcast_completed: ['rate==1'],
  },
};

function getAuthToken() {
  if (__ENV.ACCESS_TOKEN) {
    return __ENV.ACCESS_TOKEN;
  }

  const email = __ENV.ADMIN_EMAIL;
  const password = __ENV.ADMIN_PASSWORD;
  if (!email || !password) {
    throw new Error(
      'Provide either ACCESS_TOKEN or both ADMIN_EMAIL and ADMIN_PASSWORD environment variables.',
    );
  }

  const loginRes = http.post(
    `${API_PREFIX}/auth/login`,
    JSON.stringify({ email, password }),
    {
      headers: { 'Content-Type': 'application/json' },
      tags: { name: 'auth_login' },
    },
  );

  const ok = check(loginRes, {
    'setup login status is 200': (r) => r.status === 200,
    'setup login returned accessToken': (r) => Boolean(r.json('accessToken')),
  });

  if (!ok) {
    throw new Error(`Setup login failed: status=${loginRes.status} body=${loginRes.body}`);
  }

  return loginRes.json('accessToken');
}

function resolveTemplateId(token) {
  if (__ENV.TEMPLATE_ID) {
    return __ENV.TEMPLATE_ID;
  }

  const tplRes = http.get(`${API_PREFIX}/templates?status=APPROVED`, {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
    },
    tags: { name: 'get_approved_templates' },
  });

  if (tplRes.status !== 200) {
    throw new Error(`Failed to fetch approved templates: status=${tplRes.status}`);
  }

  const body = tplRes.json();
  const list = Array.isArray(body) ? body : body?.data || body?.items || [];
  const approved = list.find((t) => t && t.status === 'APPROVED') || list[0];
  if (!approved || !approved.id) {
    throw new Error('No APPROVED template found. Pass TEMPLATE_ID env var explicitly.');
  }

  return approved.id;
}

export function setup() {
  const token = getAuthToken();
  const templateId = resolveTemplateId(token);
  return { token, templateId };
}

export default function (data) {
  const headers = {
    Authorization: `Bearer ${data.token}`,
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };

  let audienceFilters;
  if (__ENV.AUDIENCE_FILTERS_JSON) {
    audienceFilters = JSON.parse(__ENV.AUDIENCE_FILTERS_JSON);
  }

  // 1. Create broadcast campaign
  const payload = {
    name: `k6-load-broadcast-${Date.now()}`,
    type: __ENV.CAMPAIGN_TYPE || 'ANNOUNCEMENT',
    template_id: data.templateId,
    ...(audienceFilters ? { audience_filters: audienceFilters } : {}),
  };

  const createRes = http.post(`${API_PREFIX}/campaigns`, JSON.stringify(payload), {
    headers,
    tags: { name: 'create_campaign' },
  });

  const createdOk = check(createRes, {
    'POST /campaigns status is 201': (r) => r.status === 201,
    'campaign id returned': (r) => Boolean(r.json('id')),
    'resolvedRecipientCount >= 1': (r) => Number(r.json('resolvedRecipientCount') || 0) >= 1,
  });

  if (!createdOk) {
    broadcastCompleted.add(false);
    throw new Error(`Campaign creation failed: status=${createRes.status} body=${createRes.body}`);
  }

  const campaignId = createRes.json('id');
  const campaignStatus = createRes.json('status');
  const resolvedCount = Number(createRes.json('resolvedRecipientCount') || 0);

  if (resolvedCount !== EXPECTED_RECIPIENTS) {
    console.warn(
      `Expected ${EXPECTED_RECIPIENTS} opted-in recipients, but resolvedRecipientCount=${resolvedCount}`,
    );
  }

  // 2. Dispatch (or approve if PENDING_APPROVAL, which auto-dispatches)
  const dispatchStart = Date.now();
  const actionPath =
    campaignStatus === 'PENDING_APPROVAL'
      ? `${API_PREFIX}/campaigns/${campaignId}/approve`
      : `${API_PREFIX}/campaigns/${campaignId}/dispatch`;

  const dispatchRes = http.post(actionPath, null, {
    headers,
    tags: { name: 'dispatch_campaign' },
  });

  const dispatchedOk = check(dispatchRes, {
    'dispatch/approve status is 200': (r) => r.status === 200,
  });

  if (!dispatchedOk) {
    broadcastCompleted.add(false);
    throw new Error(`Campaign dispatch failed: status=${dispatchRes.status} body=${dispatchRes.body}`);
  }

  // 3. Poll health queue depth & campaign completion
  const deadline = dispatchStart + POLL_TIMEOUT_SEC * 1000;
  let completed = false;

  while (Date.now() < deadline) {
    const healthRes = http.get(`${API_PREFIX}/health`, {
      headers: { Accept: 'application/json' },
      tags: { name: 'poll_health_queue' },
    });

    let queueEmpty = false;
    if (healthRes.status === 200) {
      const depth = healthRes.json('bullmq.depth');
      if (depth) {
        const waiting = Number(depth.waiting || 0);
        const active = Number(depth.active || 0);
        const delayed = Number(depth.delayed || 0);
        const failed = Number(depth.failed || 0);
        bullmqWaitingDepth.add(waiting);
        bullmqActiveDepth.add(active);
        bullmqFailedDepth.add(failed);
        queueEmpty = waiting === 0 && active === 0 && delayed === 0;
      }
    }

    const statusRes = http.get(`${API_PREFIX}/campaigns/${campaignId}`, {
      headers,
      tags: { name: 'poll_campaign_status' },
    });

    if (statusRes.status === 200) {
      const status = statusRes.json('status');
      if (TERMINAL_STATUSES.has(status) || (queueEmpty && status !== 'DRAFT')) {
        completed = status === 'COMPLETED' || status === 'PARTIAL_FAILURE' || queueEmpty;
        break;
      }
    }

    sleep(POLL_INTERVAL_SEC);
  }

  broadcastCompletionMs.add(Date.now() - dispatchStart);
  broadcastCompleted.add(completed);

  check(completed, {
    'broadcast drained and completed within timeout': (v) => v === true,
  });
}
