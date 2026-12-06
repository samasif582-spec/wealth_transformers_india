import http from 'k6/http';
import { check, sleep } from 'k6';
import { Trend, Rate } from 'k6/metrics';

/**
 * k6 Load Test: 200 Concurrent VUs against Core API Endpoints
 *
 * Targets:
 *   - GET /api/v1/clients?page=1&limit=20 (authenticated)
 *   - GET /api/v1/analytics/dashboard?days=7 (authenticated)
 *   - GET /api/v1/health (public)
 *
 * Usage:
 *   k6 run -e BASE_URL=http://localhost:3000 -e ADMIN_EMAIL=admin@example.com -e ADMIN_PASSWORD=... tests/load/api-200-users.js
 *   k6 run -e BASE_URL=https://staging.example.com -e ACCESS_TOKEN=<jwt> tests/load/api-200-users.js
 */

const BASE_URL = (__ENV.BASE_URL || 'http://localhost:3000').replace(/\/+$/, '');
const API_PREFIX = `${BASE_URL}/api/v1`;

const clientsLatency = new Trend('clients_duration_ms', true);
const analyticsLatency = new Trend('analytics_duration_ms', true);
const healthLatency = new Trend('health_duration_ms', true);
const apiErrorRate = new Rate('api_error_rate');

export const options = {
  stages: [
    { duration: __ENV.RAMP_UP || '30s', target: Number(__ENV.TARGET_VUS || 200) },
    { duration: __ENV.HOLD_DURATION || '2m', target: Number(__ENV.TARGET_VUS || 200) },
    { duration: __ENV.RAMP_DOWN || '15s', target: 0 },
  ],
  thresholds: {
    http_req_duration: ['p(95)<500'],
    http_req_failed: ['rate<0.01'],
    api_error_rate: ['rate<0.01'],
    clients_duration_ms: ['p(95)<500'],
    analytics_duration_ms: ['p(95)<500'],
    health_duration_ms: ['p(95)<500'],
  },
};

export function setup() {
  if (__ENV.ACCESS_TOKEN) {
    return { token: __ENV.ACCESS_TOKEN };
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

  return { token: loginRes.json('accessToken') };
}

export default function (data) {
  const authHeaders = {
    Authorization: `Bearer ${data.token}`,
    Accept: 'application/json',
  };

  // 1. Authenticated /clients list
  const clientsRes = http.get(`${API_PREFIX}/clients?page=1&limit=20`, {
    headers: authHeaders,
    tags: { name: 'get_clients' },
  });
  clientsLatency.add(clientsRes.timings.duration);
  const clientsOk = check(clientsRes, {
    'GET /clients status is 200': (r) => r.status === 200,
  });
  apiErrorRate.add(!clientsOk);

  // 2. Authenticated /analytics/dashboard
  const analyticsRes = http.get(`${API_PREFIX}/analytics/dashboard?days=7`, {
    headers: authHeaders,
    tags: { name: 'get_analytics' },
  });
  analyticsLatency.add(analyticsRes.timings.duration);
  const analyticsOk = check(analyticsRes, {
    'GET /analytics/dashboard status is 200': (r) => r.status === 200,
  });
  apiErrorRate.add(!analyticsOk);

  // 3. /health check
  const healthRes = http.get(`${API_PREFIX}/health`, {
    headers: { Accept: 'application/json' },
    tags: { name: 'get_health' },
  });
  healthLatency.add(healthRes.timings.duration);
  const healthOk = check(healthRes, {
    'GET /health status is 200': (r) => r.status === 200,
  });
  apiErrorRate.add(!healthOk);

  sleep(Number(__ENV.SLEEP_SEC || 0.5));
}
