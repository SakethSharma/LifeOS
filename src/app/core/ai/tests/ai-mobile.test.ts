/**
 * Mobile (Android) AI connectivity: backend address resolution, the request
 * client as the Android app uses it, and the "Check connection" diagnostics.
 * Synthetic values only. Run with: npm run test:app
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { AiBackendClient } from '../ai-backend-client';
import type { AiRequestLogEntry } from '../ai-backend-client';
import { AiBackendEndpointStore, AI_BACKEND_URL_STORAGE_KEY, parseBackendUrl, resolveBackend } from '../ai-backend-endpoint';
import { nativeBackendBaseUrl } from '../ai-backend.config';
import { AiRequestError } from '../ai-errors';
import { classifyNativeError, diagnoseAiConnection, interpretHealth } from '../ai-diagnostics';
import type { DiagnosisDeps, NativeHttpResponse } from '../ai-diagnostics';

const API = 'https://lifeos-api.example.app';
const ACCESS_CODE = 'TEST-access-code_0123456789abcdefghijklmnop';
const CREDENTIAL = 'sealed.credential.token';

class MemoryStorage implements Storage {
  private map = new Map<string, string>();
  get length() { return this.map.size; }
  clear() { this.map.clear(); }
  getItem(k: string) { return this.map.get(k) ?? null; }
  key(i: number) { return [...this.map.keys()][i] ?? null; }
  removeItem(k: string) { this.map.delete(k); }
  setItem(k: string, v: string) { this.map.set(k, v); }
}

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

// ---- Backend address ------------------------------------------------------------------

test('address: web uses same origin; Android uses the phone, then the build, else none', () => {
  assert.deepEqual(resolveBackend(false, API, API), { baseUrl: '', source: 'same-origin' });
  assert.deepEqual(resolveBackend(true, API, 'https://build.example'), { baseUrl: API, source: 'device' });
  assert.deepEqual(resolveBackend(true, null, 'https://build.example'), { baseUrl: 'https://build.example', source: 'build' });
  assert.deepEqual(resolveBackend(true, null, null), { baseUrl: null, source: 'none' });
});

test('address: only plain https:// origins; never localhost-style http, paths or credentials', () => {
  assert.equal(parseBackendUrl('lifeos-api.example.app'), API);
  assert.equal(parseBackendUrl(' https://lifeos-api.example.app/ '), API);
  assert.equal(parseBackendUrl('http://lifeos-api.example.app'), null, 'no cleartext');
  assert.equal(parseBackendUrl('http://192.168.1.20:8080'), null, 'no LAN dev server over http');
  assert.equal(parseBackendUrl('https://lifeos-api.example.app/api'), null);
  assert.equal(parseBackendUrl('https://user:pw@lifeos-api.example.app'), null);
  assert.equal(parseBackendUrl(''), null);
  assert.equal(nativeBackendBaseUrl('http://localhost:8888'), null);
});

test('address: saved on the phone, read back normalized, cleared', () => {
  const storage = new MemoryStorage();
  const store = new AiBackendEndpointStore(storage);
  assert.equal(store.get(), null);
  assert.equal(store.set('lifeos-api.example.app/'), API);
  assert.equal(store.get(), API);
  storage.setItem(AI_BACKEND_URL_STORAGE_KEY, 'http://evil.example');
  assert.equal(store.get(), null, 'a tampered value is never used');
  store.clear();
  assert.equal(store.get(), null);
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
  assert.equal(calls[0].url, `${API}/api/ai/test`);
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
  assert.equal(same.calls[0].url, '/api/ai/test');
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

// ---- Diagnostics ----------------------------------------------------------------------------

const HEALTH = {
  success: true,
  service: 'lifeos-ai',
  siteRole: 'api',
  credentialSecretConfigured: true,
  accessRequired: true,
  accessConfigured: true,
  accessOk: true,
};

function nativeOk(body: unknown = HEALTH, status = 200, contentType = 'application/json') {
  const seen: Record<string, string>[] = [];
  const fn = async (_url: string, headers: Record<string, string>): Promise<NativeHttpResponse> => {
    seen.push(headers);
    return { status, data: typeof body === 'string' ? body : JSON.stringify(body), contentType };
  };
  return { fn, seen };
}

function diagDeps(over: Partial<DiagnosisDeps> = {}): DiagnosisDeps {
  return {
    isNative: true,
    baseUrl: API,
    isOnline: () => true,
    accessCode: ACCESS_CODE,
    fetch: (async () => json(HEALTH)) as unknown as typeof fetch,
    nativeGet: nativeOk().fn,
    testProvider: async () => 'ok',
    ...over,
  };
}

const failingNative = (code: string, message: string) => async (): Promise<NativeHttpResponse> => {
  throw Object.assign(new Error(message), { code });
};

test('diagnose: all good → OK, every step passes', async () => {
  const d = await diagnoseAiConnection(diagDeps());
  assert.equal(d.code, 'OK');
  assert.ok(d.ok);
  assert.deepEqual(d.steps.map((s) => s.state), ['ok', 'ok', 'ok', 'ok', 'ok', 'ok', 'ok']);
});

test('diagnose: names the failing step — address, offline, DNS, TLS, timeout, unreachable', async () => {
  assert.equal((await diagnoseAiConnection(diagDeps({ baseUrl: null }))).code, 'NO_BACKEND_URL');
  assert.equal((await diagnoseAiConnection(diagDeps({ isOnline: () => false }))).code, 'OFFLINE');
  const cases: [string, string, string][] = [
    ['UnknownHostException', 'Unable to resolve host "lifeos-api.example.app"', 'DNS_FAILURE'],
    ['SSLHandshakeException', 'java.security.cert.CertPathValidatorException: Trust anchor not found', 'TLS_FAILURE'],
    ['SocketTimeoutException', 'timeout', 'CONNECT_TIMEOUT'],
    ['ConnectException', 'Failed to connect', 'UNREACHABLE'],
  ];
  for (const [c, m, expected] of cases) {
    const d = await diagnoseAiConnection(diagDeps({ nativeGet: failingNative(c, m) }));
    assert.equal(d.code, expected, c);
    assert.equal(d.steps.find((s) => s.id === 'reach')?.state, 'fail');
  }
});

test('diagnose: password-protected website, wrong address, CORS', async () => {
  const protectedSite = nativeOk('<html>Site protection</html>', 401, 'text/html');
  assert.equal((await diagnoseAiConnection(diagDeps({ nativeGet: protectedSite.fn }))).code, 'SITE_PROTECTED');

  const placeholder = nativeOk('<!doctype html><p>nothing here</p>', 200, 'text/html');
  assert.equal((await diagnoseAiConnection(diagDeps({ nativeGet: placeholder.fn }))).code, 'NOT_LIFEOS_BACKEND');

  const cors = await diagnoseAiConnection(
    diagDeps({
      fetch: (async () => {
        throw new TypeError('Failed to fetch');
      }) as unknown as typeof fetch,
    }),
  );
  assert.equal(cors.code, 'CORS_BLOCKED', 'reachable natively but blocked in the web view = CORS');
});

test('diagnose: server configuration and access code', async () => {
  const withHealth = (h: object) => diagDeps({ nativeGet: nativeOk({ ...HEALTH, ...h }).fn });
  assert.equal((await diagnoseAiConnection(withHealth({ credentialSecretConfigured: false }))).code, 'SERVER_SECRET_MISSING');
  assert.equal((await diagnoseAiConnection(withHealth({ accessConfigured: false }))).code, 'SERVER_ACCESS_NOT_CONFIGURED');
  assert.equal((await diagnoseAiConnection(withHealth({ accessOk: false }))).code, 'ACCESS_CODE_REJECTED');
  assert.equal((await diagnoseAiConnection({ ...withHealth({ accessOk: null }), accessCode: null })).code, 'ACCESS_CODE_MISSING');
});

test('diagnose: provider step — none connected, invalid key, expired credential', async () => {
  assert.equal((await diagnoseAiConnection(diagDeps({ testProvider: async () => 'none' }))).code, 'NO_PROVIDER');
  const invalid = await diagnoseAiConnection(diagDeps({ testProvider: async () => 'INVALID_KEY' }));
  assert.equal(invalid.code, 'PROVIDER_ERROR');
  assert.equal(invalid.providerCode, 'INVALID_KEY');
  const expired = await diagnoseAiConnection(diagDeps({ testProvider: async () => 'CREDENTIAL_EXPIRED' }));
  assert.equal(expired.providerCode, 'CREDENTIAL_EXPIRED');
  assert.match(expired.title, /enter your API key again/i);
});

test('diagnose: sends only the access code header, and only over https', async () => {
  const native = nativeOk();
  await diagnoseAiConnection(diagDeps({ nativeGet: native.fn }));
  assert.deepEqual(Object.keys(native.seen[0]), ['x-lifeos-access']);

  const sameOrigin: Call[] = [];
  await diagnoseAiConnection(
    diagDeps({
      isNative: false,
      baseUrl: '',
      nativeGet: undefined,
      fetch: (async (url: string, init: RequestInit) => {
        sameOrigin.push({ url, init });
        return json({ ...HEALTH, siteRole: 'app', accessRequired: false, accessOk: null });
      }) as unknown as typeof fetch,
    }),
  );
  assert.equal(sameOrigin[0].url, '/api/ai/health');
  assert.deepEqual(sameOrigin[0].init.headers, {});
});

test('diagnose helpers: health interpretation and native error mapping', () => {
  assert.equal(interpretHealth(200, JSON.stringify(HEALTH), 'application/json').kind, 'health');
  assert.equal(classifyNativeError({ code: 'SSLPeerUnverifiedException' }), 'TLS_FAILURE');
  assert.equal(classifyNativeError(null), 'UNREACHABLE');
});
