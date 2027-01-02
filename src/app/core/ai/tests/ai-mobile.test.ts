/**
 * Mobile (Android) AI connectivity: the internal backend configuration and
 * the request client as the Android app uses it.
 * Synthetic values only. Run with: npm run test:app
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { AiBackendClient } from '../ai-backend-client';
import type { AiRequestLogEntry } from '../ai-backend-client';
import { DEFAULT_AI_BACKEND_URL, aiBackendBaseUrl, nativeBackendBaseUrl } from '../ai-backend.config';
import { AiRequestError } from '../ai-errors';

const API = 'https://lifeos-api.example.app';
const ACCESS_CODE = 'TEST-access-code_0123456789abcdefghijklmnop';
const CREDENTIAL = 'sealed.credential.token';

type Call = { url: string; init: RequestInit };

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

function client(respond: (call: Call) => Response | Promise<Response>, opts: { baseUrl?: string | null | (() => string | null); online?: boolean; timeoutMs?: number } = {}) {
  const calls: Call[] = [];
  const log: AiRequestLogEntry[] = [];
  const c = new AiBackendClient({
    baseUrl: opts.baseUrl === undefined ? API : opts.baseUrl,
    fetch: (async (url: string, init: RequestInit) => {
      const call = { url, init };
      calls.push(call);
      return respond(call);
    }) as unknown as typeof fetch,
    isOnline: () => opts.online ?? true,
    accessCode: () => ACCESS_CODE,
    timeoutMs: opts.timeoutMs,
    onRequestLog: (e) => log.push(e),
  });
  return { c, calls, log };
}

async function code(p: Promise<unknown>): Promise<string> {
  try {
    await p;
    return 'ok';
  } catch (err) {
    assert.ok(err instanceof AiRequestError, String(err));
    return err.code;
  }
}

// ---- Backend address (internal) -------------------------------------------------------

test('address: web uses same origin; Android always uses the internal API site', () => {
  assert.equal(aiBackendBaseUrl(false), '');
  assert.equal(aiBackendBaseUrl(true), DEFAULT_AI_BACKEND_URL);
  assert.equal(DEFAULT_AI_BACKEND_URL, 'https://lifeos-ssv-api.netlify.app');
});

test('address: only plain https:// origins; never localhost-style http, paths or credentials', () => {
  assert.equal(nativeBackendBaseUrl(' https://lifeos-api.example.app/ '), API);
  assert.equal(nativeBackendBaseUrl('http://lifeos-api.example.app'), null, 'no cleartext');
  assert.equal(nativeBackendBaseUrl('http://192.168.1.20:8080'), null, 'no LAN dev server over http');
  assert.equal(nativeBackendBaseUrl('https://lifeos-api.example.app/api'), null);
  assert.equal(nativeBackendBaseUrl('https://user:pw@lifeos-api.example.app'), null);
  assert.equal(nativeBackendBaseUrl(''), null);
  assert.equal(nativeBackendBaseUrl('http://localhost:8888'), null);
});

// ---- Client as the Android app uses it ------------------------------------------------

test('client: missing configuration → BACKEND_UNAVAILABLE without any network call', async () => {
  const { c, calls, log } = client(() => json({}), { baseUrl: null });
  assert.equal(await code(c.test('openai', CREDENTIAL)), 'BACKEND_UNAVAILABLE');
  assert.equal(calls.length, 0);
  assert.equal(log[0].outcome, 'BACKEND_UNAVAILABLE');
});

test('client: an address entered later is used on the next request (read per request)', async () => {
  let url: string | null = null;
  const { c, calls } = client(() => json({ success: true, provider: 'openai' }), { baseUrl: () => url });
  assert.equal(await code(c.test('openai', CREDENTIAL)), 'BACKEND_UNAVAILABLE');
  url = API;
  assert.equal(await code(c.test('openai', CREDENTIAL)), 'ok');
  assert.equal(calls[0].url, `${API}/api/ai/test?ngsw-bypass=true`);
});

test('client: headers — access code and credential to the https backend; never to same origin', async () => {
  const remote = client(() => json({ success: true, provider: 'openai' }));
  await remote.c.test('openai', CREDENTIAL);
  const h = remote.calls[0].init.headers as Record<string, string>;
  assert.equal(h['x-lifeos-access'], ACCESS_CODE);
  assert.equal(h['x-lifeos-ai-credential'], CREDENTIAL);
  assert.equal(h['content-type'], 'application/json');

  const same = client(() => json({ success: true, provider: 'openai' }), { baseUrl: '' });
  await same.c.test('openai', CREDENTIAL);
  assert.equal((same.calls[0].init.headers as Record<string, string>)['x-lifeos-access'], undefined);
  assert.equal(same.calls[0].url, '/api/ai/test?ngsw-bypass=true');
});

test('client: network failure, offline, timeout', async () => {
  const net = client(() => {
    throw new TypeError('Failed to fetch');
  });
  assert.equal(await code(net.c.test('openai', CREDENTIAL)), 'NETWORK_ERROR');

  const offline = client(() => json({}), { online: false });
  assert.equal(await code(offline.c.test('openai', CREDENTIAL)), 'OFFLINE');
  assert.equal(offline.calls.length, 0);

  const slow = client(
    ({ init }) =>
      new Promise<Response>((_, reject) => {
        init.signal?.addEventListener('abort', () => reject(init.signal!.reason));
      }),
    { timeoutMs: 30 },
  );
  assert.equal(await code(slow.c.test('openai', CREDENTIAL)), 'TIMEOUT');
});

test('client: invalid backend responses are named, not blamed on the key', async () => {
  const html200 = client(() => new Response('<!doctype html><p>app</p>', { status: 200, headers: { 'content-type': 'text/html' } }));
  assert.equal(await code(html200.c.test('openai', CREDENTIAL)), 'BACKEND_NOT_RUNNING');

  const protectedSite = client(() => new Response('<html>Password</html>', { status: 401, headers: { 'content-type': 'text/html' } }));
  assert.equal(await code(protectedSite.c.test('openai', CREDENTIAL)), 'BACKEND_PROTECTED');

  const gateway = client(() => new Response('upstream timeout', { status: 504 }));
  assert.equal(await code(gateway.c.test('openai', CREDENTIAL)), 'TIMEOUT');

  const garbage = client(() => json({ success: false, errorCode: 'NOT_A_CODE' }, 500));
  assert.equal(await code(garbage.c.test('openai', CREDENTIAL)), 'UNKNOWN_ERROR');
});

test('client: provider errors, access and credential expiry come through as their own codes', async () => {
  for (const [errorCode, status] of [
    ['QUOTA_EXCEEDED', 402],
    ['RATE_LIMITED', 429],
    ['INVALID_KEY', 401],
    ['CREDENTIAL_EXPIRED', 401],
    ['ACCESS_DENIED', 401],
    ['TIMEOUT', 504],
  ] as const) {
    const { c } = client(() => json({ success: false, errorCode }, status));
    assert.equal(await code(c.test('openai', CREDENTIAL)), errorCode);
  }
});

test('client: a successful Android request, and the log holds no secrets', async () => {
  const { c, log } = client(() => json({ success: true, message: 'Your spending rose 12%.' }));
  const text = await c.extract({ provider: 'openai', task: 'monthly_analysis', blocks: [{ type: 'text', text: '{}' }] } as never, CREDENTIAL);
  assert.equal(text, 'Your spending rose 12%.');
  assert.equal(log.length, 1);
  assert.deepEqual({ route: log[0].route, host: log[0].host, status: log[0].status, outcome: log[0].outcome }, {
    route: 'extract',
    host: 'lifeos-api.example.app',
    status: 200,
    outcome: 'ok',
  });
  const logged = JSON.stringify(log);
  for (const secret of [ACCESS_CODE, CREDENTIAL, 'monthly_analysis', 'spending']) assert.ok(!logged.includes(secret), secret);
});

test('config: the access code is internal — never in the source, only compiled in from LIFEOS_AI_ACCESS_CODE', async () => {
  const { AI_BACKEND_ACCESS_CODE } = await import('../ai-backend.config');
  assert.equal(AI_BACKEND_ACCESS_CODE, null, 'no build define in tests → no code, and none is hard-coded');
});
