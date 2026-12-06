import http from 'k6/http';
import { check, sleep } from 'k6';
import { Trend, Rate } from 'k6/metrics';

/**
 * k6 Load Test: 500 Concurrent SSE Connections
 *
 * Flow per VU:
 *   1. POST /api/v1/clients/events/ticket (authenticated) -> { ticket, expiresIn }
 *   2. GET  /api/v1/clients/events?ticket=<ticket> (Accept: text/event-stream)
 *
 * Note: Because ChatEventsService.stream() is a long-lived SSE stream (initial `ping`
 * immediately, then every 20s), standard k6 `http.get` holds the socket open until
 * `SSE_HOLD_TIMEOUT` expires. `sse_ticket` enforces strict HTTP 200 & p(95)<500ms,
 * while `sse_stream_established` verifies the SSE handshake + initial ping payload.
 *
 * Usage:
 *   k6 run -e BASE_URL=http://localhost:3000 -e ACCESS_TOKEN=<jwt> tests/load/sse-500-connections.js
 */

const BASE_URL = (__ENV.BASE_URL || 'http://localhost:3000').replace(/\/+$/, '');
const API_PREFIX = `${BASE_URL}/api/v1`;
const TARGET_VUS = Number(__ENV.TARGET_VUS || 500);
const SSE_HOLD_TIMEOUT = __ENV.SSE_HOLD_TIMEOUT || '22s';

const ticketLatency = new Trend('sse_ticket_duration_ms', true);
const sseTicketOkRate = new Rate('sse_ticket_ok');
const sseStreamEstablished = new Rate('sse_stream_established');

export const options = {
  stages: [
    { duration: __ENV.RAMP_UP || '30s', target: TARGET_VUS },
    { duration: __ENV.HOLD_DURATION || '1m', target: TARGET_VUS },
    { duration: __ENV.RAMP_DOWN || '15s', target: 0 },
  ],
  thresholds: {
    'http_req_failed{name:sse_ticket}': ['rate<0.01'],
    'http_req_duration{name:sse_ticket}': ['p(95)<500'],
    sse_ticket_ok: ['rate>0.99'],
    sse_stream_established: ['rate>0.99'],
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
  // 1. Issue single-use 60s SSE ticket
  const ticketRes = http.post(`${API_PREFIX}/clients/events/ticket`, null, {
    headers: {
      Authorization: `Bearer ${data.token}`,
      Accept: 'application/json',
    },
    tags: { name: 'sse_ticket' },
  });

  ticketLatency.add(ticketRes.timings.duration);
  const ticketOk = check(ticketRes, {
    'SSE ticket status is 200': (r) => r.status === 200,
    'SSE ticket string present': (r) => Boolean(r.json('ticket')),
  });
  sseTicketOkRate.add(ticketOk);

  if (!ticketOk) {
    sseStreamEstablished.add(false);
    sleep(1);
    return;
  }

  const ticket = ticketRes.json('ticket');

  // 2. Open SSE EventSource stream and hold for SSE_HOLD_TIMEOUT
  const sseRes = http.get(
    `${API_PREFIX}/clients/events?ticket=${encodeURIComponent(ticket)}`,
    {
      headers: {
        Accept: 'text/event-stream',
        'Cache-Control': 'no-cache',
      },
      timeout: SSE_HOLD_TIMEOUT,
      responseType: 'text',
      tags: { name: 'sse_stream' },
    },
  );

  // Server sends HTTP 200 and an immediate `ping` event on subscribe;
  // when SSE_HOLD_TIMEOUT elapses, k6 may report status 0 with the received ping body.
  const hasPing = typeof sseRes.body === 'string' && sseRes.body.includes('"ping"');
  const streamOk = check(sseRes, {
    'SSE stream accepted (200 or ping received)': (r) => r.status === 200 || hasPing,
    'SSE initial ping event received': () => hasPing,
  });
  sseStreamEstablished.add(streamOk);

  sleep(Number(__ENV.SLEEP_SEC || 0.5));
}
