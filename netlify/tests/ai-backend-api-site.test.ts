/**
 * The API-only backend site (LIFEOS_SITE_ROLE=api) and the guarantee that the
 * private website's behaviour is unchanged. Synthetic secrets only.
 * Run with: npm run test:ai
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

import { AI_ACCESS_HEADER, AI_CREDENTIAL_HEADER } from '../../src/app/core/ai/ai-contract';
import { openCredential, sealCredential } from '../ai/credential-seal';
import type { AiBackendDeps, SafeLogFields } from '../ai/handlers';
import { AI_ROUTE_HANDLERS, handleAiRequest, readBackendEnv } from '../ai/handlers';
import { config as functionConfig } from '../functions/ai.mts';

const SECRET = 'test-secret-that-is-long-enough-0123456789';
const API_KEY = 'sk-ant-api03-THISISASECRETKEYVALUE9876';
const ACCESS_CODE = 'TEST-access-code_0123456789abcdefghijklmnop';
const ACCESS_HASH = createHash('sha256').update(ACCESS_CODE).digest('hex');
const NOW = Date.UTC(2026, 9, 11);
const DAY = 86_400_000;

const API_ENV = { LIFEOS_SITE_ROLE: 'api', AI_ACCESS_CODE_SHA256: ACCESS_HASH };
// Routes that do AI work. `health` is the configuration check: it does no AI
// work and answers without the access code (tested on its own below).
const ROUTES = Object.keys(AI_ROUTE_HANDLERS).filter((route) => route !== 'health');

function setup(envOverrides: Record<string, string> = {}, providerStatus = 200) {
  const providerCalls: string[] = [];
  const logs: { event: string; fields: SafeLogFields }[] = [];
  const deps: AiBackendDeps = {
    env: readBackendEnv({ AI_CREDENTIAL_SECRET: SECRET, AI_PROVIDER_TIMEOUT_MS: '2000', ...envOverrides }),
    fetch: (async (url: string) => {
      providerCalls.push(url);
      return new Response(JSON.stringify({ data: [], content: [{ type: 'text', text: 'hello' }] }), {
        status: providerStatus,
        headers: { 'content-type': 'application/json' },
      });
    }) as unknown as typeof fetch,
    log: (event, fields) => logs.push({ event, fields }),
    now: () => NOW,
  };
  return { deps, providerCalls, logs };
}

function request(route: string, body: unknown, headers: Record<string, string> = {}, method = 'POST'): Request {
  return new Request(`https://lifeos-api.example/api/ai/${route}`, {
    method,
    headers: { 'content-type': 'application/json', origin: 'https://localhost', ...headers },
    ...(method === 'POST' ? { body: typeof body === 'string' ? body : JSON.stringify(body) } : {}),
  });
}

function bodyFor(route: string): Record<string, unknown> {
  switch (route) {
    case 'connect':
      return { provider: 'anthropic', apiKey: API_KEY };
    case 'chat':
      return { provider: 'anthropic', message: 'Hi' };
    case 'extract':
      return { provider: 'anthropic', task: 'salary_document', blocks: [{ type: 'text', text: 'Basic 50000' }] };
    default:
      return { provider: 'anthropic' };
  }
}

async function read(response: Response) {
  const text = await response.text();
  return { status: response.status, body: JSON.parse(text) as Record<string, unknown>, headers: response.headers };
}

async function credential(issuedAt = NOW): Promise<Record<string, string>> {
  return { [AI_CREDENTIAL_HEADER]: await sealCredential({ provider: 'anthropic', apiKey: API_KEY }, SECRET, issuedAt) };
}

/** A token in the format sealed before issue times were added (no "t"). */
async function legacyToken(): Promise<string> {
  const material = await crypto.subtle.importKey('raw', new TextEncoder().encode(SECRET), 'HKDF', false, ['deriveKey']);
  const key = await crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: new TextEncoder().encode('lifeos-ai-credential-salt'), info: new TextEncoder().encode('aes-256-gcm') },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt'],
  );
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: new TextEncoder().encode('lifeos-ai-credential-v1') },
    key,
    new TextEncoder().encode(JSON.stringify({ p: 'anthropic', k: API_KEY })),
  );
  return `v1.${Buffer.from(iv).toString('base64url')}.${Buffer.from(new Uint8Array(ct)).toString('base64url')}`;
}

// ---- Environment -------------------------------------------------------------------------

test('env: the website keeps its defaults; the API site is strict', () => {
  const site = readBackendEnv({ AI_CREDENTIAL_SECRET: SECRET });
  assert.equal(site.siteRole, 'app');
  assert.deepEqual(site.allowedOrigins, ['https://localhost', 'capacitor://localhost', 'http://localhost']);
  assert.equal(site.credentialMaxAgeMs, null);

  const api = readBackendEnv({ AI_CREDENTIAL_SECRET: SECRET, ...API_ENV });
  assert.equal(api.siteRole, 'api');
  assert.deepEqual(api.allowedOrigins, ['https://localhost']);
  assert.equal(api.accessCodeHash, ACCESS_HASH);
  assert.equal(api.credentialMaxAgeMs, 90 * DAY);

  assert.equal(readBackendEnv({ ...API_ENV, AI_CREDENTIAL_MAX_AGE_DAYS: '30' }).credentialMaxAgeMs, 30 * DAY);
  for (const bad of ['0', '-5', '400', 'soon']) {
    assert.equal(readBackendEnv({ ...API_ENV, AI_CREDENTIAL_MAX_AGE_DAYS: bad }).credentialMaxAgeMs, 90 * DAY, bad);
  }
  for (const bad of ['', 'abc', ACCESS_HASH.slice(1), `${ACCESS_HASH}0`, ACCESS_CODE]) {
    assert.equal(readBackendEnv({ ...API_ENV, AI_ACCESS_CODE_SHA256: bad }).accessCodeHash, undefined, bad);
  }
  assert.equal(readBackendEnv({ ...API_ENV, AI_ACCESS_CODE_SHA256: ACCESS_HASH.toUpperCase() }).accessCodeHash, ACCESS_HASH);
});

// ---- Authentication -------------------------------------------------------------------------

test('api site: every route refuses a missing, wrong or malformed access code — before any provider call', async () => {
  const { deps, providerCalls } = setup(API_ENV);
  const cred = await credential();
  const wrong = { ...cred, [AI_ACCESS_HEADER]: `${ACCESS_CODE.slice(0, -1)}X` };
  const malformed = { ...cred, [AI_ACCESS_HEADER]: 'short' };
  const hashInstead = { ...cred, [AI_ACCESS_HEADER]: ACCESS_HASH };

  for (const route of ROUTES) {
    for (const headers of [cred, wrong, malformed, hashInstead]) {
      const res = await read(await handleAiRequest(request(route, bodyFor(route), headers), deps));
      assert.equal(res.status, 401, route);
      assert.deepEqual(res.body, { success: false, errorCode: 'ACCESS_DENIED' }, route);
    }
  }

  assert.equal(providerCalls.length, 0);
});

test('api site: the access check runs before the body is parsed', async () => {
  const { deps } = setup(API_ENV);
  const res = await read(await handleAiRequest(request('chat', '{not json'), deps));
  assert.equal(res.body['errorCode'], 'ACCESS_DENIED');
});

test('api site: with the right access code every route works as on the website', async () => {
  const { deps, providerCalls } = setup(API_ENV);
  const headers = { ...(await credential()), [AI_ACCESS_HEADER]: ACCESS_CODE };

  for (const route of ROUTES) {
    const res = await read(await handleAiRequest(request(route, bodyFor(route), headers), deps));
    assert.equal(res.status, 200, route);
    assert.equal(res.body['success'], true, route);
  }

  assert.equal(providerCalls.length, ROUTES.length);
});

test('api site: fails closed (500, nothing runs) when AI_ACCESS_CODE_SHA256 is missing or malformed', async () => {
  for (const hash of [undefined, 'not-a-hash']) {
    const env: Record<string, string> = { LIFEOS_SITE_ROLE: 'api' };
    if (hash) env['AI_ACCESS_CODE_SHA256'] = hash;
    const { deps, providerCalls, logs } = setup(env);
    const headers = { ...(await credential()), [AI_ACCESS_HEADER]: ACCESS_CODE };

    for (const route of ROUTES) {
      const res = await read(await handleAiRequest(request(route, bodyFor(route), headers), deps));
      assert.equal(res.status, 500, route);
      assert.equal(res.body['errorCode'], 'SERVER_ERROR', route);
    }

    assert.equal(providerCalls.length, 0);
    assert.ok(logs.some((l) => l.event === 'config'));
  }
});

// ---- Unchanged private website ---------------------------------------------------------------

test('website: no access code is needed or checked — even if an access hash is set there by mistake', async () => {
  const envs: Record<string, string>[] = [{}, { AI_ACCESS_CODE_SHA256: ACCESS_HASH }];
  for (const env of envs) {
    const { deps } = setup(env);
    const headers = await credential();

    for (const route of ROUTES) {
      const res = await read(await handleAiRequest(request(route, bodyFor(route), headers), deps));
      assert.equal(res.status, 200, route);
    }
  }
});

test('website: credentials never expire there, including ones sealed before issue times existed', async () => {
  const { deps } = setup();
  for (const token of [await legacyToken(), (await credential(NOW - 400 * DAY))[AI_CREDENTIAL_HEADER]]) {
    const res = await read(await handleAiRequest(request('test', { provider: 'anthropic' }, { [AI_CREDENTIAL_HEADER]: token }), deps));
    assert.equal(res.status, 200);
  }
});

// ---- Credential handling ------------------------------------------------------------------------

test('api site: sealed credentials expire after the maximum age; old-format and future-dated ones are refused', async () => {
  const { deps, providerCalls } = setup(API_ENV);
  const access = { [AI_ACCESS_HEADER]: ACCESS_CODE };

  const fresh = await read(await handleAiRequest(request('test', { provider: 'anthropic' }, { ...(await credential(NOW - 89 * DAY)), ...access }), deps));
  assert.equal(fresh.status, 200);

  const refused = [
    (await credential(NOW - 91 * DAY))[AI_CREDENTIAL_HEADER],
    (await credential(NOW + DAY))[AI_CREDENTIAL_HEADER],
    await legacyToken(),
  ];
  for (const token of refused) {
    const res = await read(await handleAiRequest(request('test', { provider: 'anthropic' }, { [AI_CREDENTIAL_HEADER]: token, ...access }), deps));
    assert.equal(res.status, 401);
    assert.equal(res.body['errorCode'], 'CREDENTIAL_EXPIRED', 'the app asks for the key again');
  }

  assert.equal(providerCalls.length, 1);
});

test('api site: /connect seals with the current time; the raw key never comes back', async () => {
  const { deps } = setup(API_ENV);
  const res = await read(await handleAiRequest(request('connect', bodyFor('connect'), { [AI_ACCESS_HEADER]: ACCESS_CODE }), deps));

  assert.equal(res.status, 200);
  assert.ok(!JSON.stringify(res.body).includes(API_KEY));
  const token = String(res.body['credential']);
  assert.ok(await openCredential(token, SECRET, { maxAgeMs: DAY, now: NOW + DAY - 1 }));
  assert.equal(await openCredential(token, SECRET, { maxAgeMs: DAY, now: NOW + DAY + 1 }), null);
});

// ---- CORS ----------------------------------------------------------------------------------------

test('cors (api site): only the Android app origin; preflight allows the access header without needing it', async () => {
  const { deps } = setup(API_ENV);

  const preflight = await handleAiRequest(request('chat', null, {}, 'OPTIONS'), deps);
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-origin'), 'https://localhost');
  const allowed = preflight.headers.get('access-control-allow-headers') ?? '';
  assert.ok(allowed.includes(AI_ACCESS_HEADER) && allowed.includes(AI_CREDENTIAL_HEADER));
  assert.equal(preflight.headers.get('access-control-allow-credentials'), null, 'no cookies');

  for (const origin of ['capacitor://localhost', 'http://localhost', 'https://lifeos-ssv.netlify.app', 'https://evil.example', 'null']) {
    const res = await handleAiRequest(request('chat', null, { origin }, 'OPTIONS'), deps);
    assert.equal(res.headers.get('access-control-allow-origin'), null, origin);
  }

  // Error responses carry CORS too, so the app can read ACCESS_DENIED.
  const denied = await handleAiRequest(request('chat', bodyFor('chat')), deps);
  assert.equal(denied.headers.get('access-control-allow-origin'), 'https://localhost');
});

test('cors (website): unchanged — the three app origins, plus AI_ALLOWED_ORIGINS', async () => {
  const { deps } = setup({ AI_ALLOWED_ORIGINS: 'https://extra.example' });
  for (const origin of ['https://localhost', 'capacitor://localhost', 'http://localhost', 'https://extra.example']) {
    const res = await handleAiRequest(request('chat', null, { origin }, 'OPTIONS'), deps);
    assert.equal(res.headers.get('access-control-allow-origin'), origin);
  }
});

// ---- Logging --------------------------------------------------------------------------------------

test('logging: never contains the access code, its hash, keys or credentials', async () => {
  const consoleLines: string[] = [];
  const original = { log: console.log, error: console.error, warn: console.warn, info: console.info };
  for (const name of ['log', 'error', 'warn', 'info'] as const) {
    console[name] = (...args: unknown[]) => void consoleLines.push(args.map(String).join(' '));
  }

  try {
    const { deps, logs } = setup(API_ENV, 401);
    const cred = await credential();
    await handleAiRequest(request('chat', bodyFor('chat'), { ...cred, [AI_ACCESS_HEADER]: ACCESS_CODE }), deps);
    await handleAiRequest(request('chat', bodyFor('chat'), { ...cred, [AI_ACCESS_HEADER]: `${ACCESS_CODE}x` }), deps);
    await handleAiRequest(request('connect', bodyFor('connect'), { [AI_ACCESS_HEADER]: ACCESS_CODE }), deps);
    const closed = setup({ LIFEOS_SITE_ROLE: 'api', AI_ACCESS_CODE_SHA256: 'bad' });
    await handleAiRequest(request('chat', bodyFor('chat'), { [AI_ACCESS_HEADER]: ACCESS_CODE }), closed.deps);

    const everything = JSON.stringify([...logs, ...closed.logs]) + consoleLines.join('\n');
    for (const secret of [ACCESS_CODE, ACCESS_HASH, ACCESS_HASH.slice(0, 16), API_KEY, cred[AI_CREDENTIAL_HEADER], SECRET]) {
      assert.ok(!everything.includes(secret), `logs must not contain ${secret.slice(0, 6)}…`);
    }
  } finally {
    Object.assign(console, original);
  }
});

// ---- Routing & rate limiting ----------------------------------------------------------------------

test('router: dispatches by route name; unknown routes get a JSON 404', async () => {
  const { deps } = setup();
  const ok = await read(await handleAiRequest(request('test/', { provider: 'anthropic' }, await credential()), deps));
  assert.equal(ok.status, 200);

  for (const route of ['unknown', 'toString', '__proto__', 'constructor']) {
    const res = await read(await handleAiRequest(request(route, {}), deps));
    assert.equal(res.status, 404, route);
    assert.equal(res.body['errorCode'], 'INVALID_REQUEST');
  }
});

test('function config: one rate-limit rule covering exactly the AI routes, within Netlify limits', () => {
  assert.deepEqual([...functionConfig.path].sort(), Object.keys(AI_ROUTE_HANDLERS).map((r) => `/api/ai/${r}`).sort());

  const { rateLimit } = functionConfig;
  assert.ok(rateLimit.windowLimit > 0 && Number.isInteger(rateLimit.windowLimit));
  // Documented: windowSize max 180 s; ["ip","domain"] is the aggregation available on every plan.
  assert.ok(rateLimit.windowSize >= 1 && rateLimit.windowSize <= 180);
  assert.deepEqual(rateLimit.aggregateBy, ['ip', 'domain']);
  // No "rewrite" action: over-limit requests are blocked with HTTP 429 (mapped to RATE_LIMITED in the app).
  assert.equal('action' in rateLimit, false);
});


// ---- health: the app's connection check ------------------------------------------

async function health(envOverrides: Record<string, string>, headers: Record<string, string> = {}, method = 'GET') {
  const { deps, providerCalls } = setup(envOverrides);
  const res = await handleAiRequest(request('health', null, headers, method), deps);
  return { res, body: (await res.json()) as Record<string, unknown>, providerCalls };
}

test('health: api site reports facts only, never values, and calls no provider', async () => {
  const { res, body, providerCalls } = await health(API_ENV);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('access-control-allow-origin'), 'https://localhost');
  assert.deepEqual(body, {
    success: true,
    service: 'lifeos-ai',
    siteRole: 'api',
    credentialSecretConfigured: true,
    accessRequired: true,
    accessConfigured: true,
    accessOk: null,
  });
  assert.equal(providerCalls.length, 0);
  const text = JSON.stringify(body);
  for (const secret of [SECRET, ACCESS_CODE, ACCESS_HASH]) assert.ok(!text.includes(secret));
});

test('health: tells a right access code from a wrong one', async () => {
  assert.equal((await health(API_ENV, { 'x-lifeos-access': ACCESS_CODE })).body['accessOk'], true);
  assert.equal((await health(API_ENV, { 'x-lifeos-access': `${ACCESS_CODE}x` })).body['accessOk'], false);
  assert.equal((await health(API_ENV, { 'x-lifeos-access': 'short' }, 'POST')).body['accessOk'], false);
});

test('health: missing server configuration is reported, not hidden', async () => {
  const noHash = await health({ LIFEOS_SITE_ROLE: 'api' });
  assert.equal(noHash.body['accessConfigured'], false);
  const noSecret = await health({ ...API_ENV, AI_CREDENTIAL_SECRET: '' });
  assert.equal(noSecret.body['credentialSecretConfigured'], false);
  const website = await health({});
  assert.equal(website.body['siteRole'], 'app');
  assert.equal(website.body['accessRequired'], false);
});

test('health: CORS preflight from the Android app is answered; other origins get no CORS headers', async () => {
  const { deps } = setup(API_ENV);
  const preflight = await handleAiRequest(
    new Request('https://lifeos-api.example/api/ai/health', { method: 'OPTIONS', headers: { origin: 'https://localhost' } }),
    deps,
  );
  assert.equal(preflight.status, 204);
  assert.match(preflight.headers.get('access-control-allow-headers') ?? '', /x-lifeos-access/);
  const other = await handleAiRequest(
    new Request('https://lifeos-api.example/api/ai/health', { method: 'GET', headers: { origin: 'https://evil.example' } }),
    deps,
  );
  assert.equal(other.headers.get('access-control-allow-origin'), null);
});
