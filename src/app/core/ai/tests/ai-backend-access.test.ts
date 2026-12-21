/**
 * App side of the owner access code for the API-only backend (Android app):
 * when it is sent, where it is stored, and how its errors are handled.
 * Run with: npm run test:ai
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { AI_ACCESS_HEADER, AI_CREDENTIAL_HEADER, isWellFormedAccessCode } from '../ai-contract';
import { AiRequestError, describeAiError } from '../ai-errors';
import { AiBackendClient } from '../ai-backend-client';
import { AI_BACKEND_ACCESS_STORAGE_KEY, AiBackendAccessStore } from '../ai-backend-access';
import { AI_CONNECTIONS_STORAGE_KEY, AiConnectionStorage } from '../ai-connection-storage';
import { AiConnectionManager } from '../ai-connection-manager';

// Synthetic test values only.
const CODE = 'TEST-access-code_0123456789abcdefghijklmnop';
const API_SITE = 'https://lifeos-api.example';

type Call = { url: string; headers: Record<string, string> };

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

function client(baseUrl: string | null, accessCode: () => string | null, respond: () => Response = () => json(200, { success: true, provider: 'gemini' })) {
  const calls: Call[] = [];
  const c = new AiBackendClient({
    baseUrl,
    isOnline: () => true,
    accessCode,
    fetch: (async (url: string, init: RequestInit) => {
      calls.push({ url, headers: init.headers as Record<string, string> });
      return respond();
    }) as unknown as typeof fetch,
  });
  return { client: c, calls };
}

async function codeOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
    return 'NO_ERROR';
  } catch (err) {
    assert.ok(err instanceof AiRequestError);
    return err.code;
  }
}

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
  } as unknown as Storage & { map: Map<string, string> };
}

test('access code format: 32–128 base64url characters only', () => {
  assert.ok(isWellFormedAccessCode(CODE));
  assert.ok(isWellFormedAccessCode('a'.repeat(32)));
  for (const bad of ['', 'short', 'a'.repeat(31), 'a'.repeat(129), `${CODE} `, `${CODE}=`, `${CODE}/`, null, 42]) {
    assert.equal(isWellFormedAccessCode(bad), false, String(bad));
  }
});

test('client: the access code goes to the https API backend, on every route', async () => {
  const { client: c, calls } = client(API_SITE, () => CODE);

  await c.test('gemini', 'sealed');
  await c.models('gemini', 'sealed').catch(() => undefined);
  await c.connect({ provider: 'gemini', apiKey: 'AIzaSyntheticKey' }).catch(() => undefined);

  assert.equal(calls.length, 3);
  for (const call of calls) {
    assert.ok(call.url.startsWith(`${API_SITE}/api/ai/`));
    assert.equal(call.headers[AI_ACCESS_HEADER], CODE);
  }
});

test('client: the website (same origin) never sends an access code, even if one is stored', async () => {
  const { client: c, calls } = client('', () => CODE);

  await c.test('gemini', 'sealed');

  assert.equal(calls[0].url, '/api/ai/test');
  assert.equal(calls[0].headers[AI_ACCESS_HEADER], undefined);
  assert.equal(calls[0].headers[AI_CREDENTIAL_HEADER], 'sealed');
});

test('client: a malformed or missing code is never sent; no backend = no request at all', async () => {
  for (const code of [null, '', 'too-short', `${CODE}\nInjected: x`]) {
    const { client: c, calls } = client(API_SITE, () => code);
    await c.test('gemini', 'sealed');
    assert.equal(calls[0].headers[AI_ACCESS_HEADER], undefined, String(code));
  }

  const unlinked = client(null, () => CODE);
  assert.equal(await codeOf(unlinked.client.test('gemini', 'sealed')), 'BACKEND_UNAVAILABLE');
  assert.equal(unlinked.calls.length, 0);
});

test('client: ACCESS_DENIED from the backend, and Netlify rate limiting (plain 429), get clear codes', async () => {
  const denied = client(API_SITE, () => null, () => json(401, { success: false, errorCode: 'ACCESS_DENIED' }));
  assert.equal(await codeOf(denied.client.test('gemini', 'sealed')), 'ACCESS_DENIED');

  // Netlify's own limiter answers before the function runs: no LifeOS JSON.
  const limited = client(API_SITE, () => CODE, () => new Response('Too Many Requests', { status: 429 }));
  assert.equal(await codeOf(limited.client.chat({ provider: 'gemini', history: [], message: 'Hi', context: null }, 'sealed')), 'RATE_LIMITED');

  const view = describeAiError('ACCESS_DENIED');
  assert.equal(view.action, 'connect');
  assert.ok(!view.message.includes(CODE));
});

test('manager: ACCESS_DENIED never marks a saved provider key as failed', async () => {
  let deny = false;
  const c = new AiBackendClient({
    baseUrl: API_SITE,
    isOnline: () => true,
    accessCode: () => CODE,
    fetch: (async (url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      if (deny) return json(401, { success: false, errorCode: 'ACCESS_DENIED' });
      if (url.endsWith('/connect')) {
        return json(200, { success: true, provider: body['provider'], credential: 'sealed-gemini', keyHint: 'AIza••••••••1234', verified: true });
      }
      return json(200, { success: true, provider: body['provider'], message: 'ok' });
    }) as unknown as typeof fetch,
  });
  const manager = new AiConnectionManager(new AiConnectionStorage(memoryStorage()), c);

  assert.equal((await manager.saveKey('gemini', 'AIzaSyntheticKey0000000000')).errorCode, null);
  deny = true;

  assert.equal(await manager.testProvider('gemini'), 'ACCESS_DENIED');
  assert.ok(manager.state.providers.gemini, 'the key is still saved');
  assert.notEqual(manager.state.providers.gemini.status, 'failed', 'the provider key itself is fine');
});

test('access store: saves only well-formed codes, under its own key, apart from AI connections', () => {
  const storage = memoryStorage();
  const store = new AiBackendAccessStore(storage);

  assert.equal(store.get(), null);
  assert.equal(store.set('nope'), false);
  assert.equal(storage.map.size, 0);

  assert.equal(store.set(`  ${CODE}  `), true);
  assert.equal(store.get(), CODE);
  assert.deepEqual([...storage.map.keys()], [AI_BACKEND_ACCESS_STORAGE_KEY]);
  assert.notEqual(AI_BACKEND_ACCESS_STORAGE_KEY, AI_CONNECTIONS_STORAGE_KEY);

  // Tampered storage is ignored rather than sent.
  storage.map.set(AI_BACKEND_ACCESS_STORAGE_KEY, 'x');
  assert.equal(store.get(), null);

  store.set(CODE);
  store.clear();
  assert.equal(store.get(), null);
  assert.equal(storage.map.size, 0);
});

test('access store: unavailable or throwing storage never crashes and never "saves"', () => {
  assert.equal(new AiBackendAccessStore(null).set(CODE), false);
  assert.equal(new AiBackendAccessStore(null).get(), null);

  const throwing = {
    getItem: () => {
      throw new Error('blocked');
    },
    setItem: () => {
      throw new Error('blocked');
    },
    removeItem: () => {
      throw new Error('blocked');
    },
  } as unknown as Storage;
  const store = new AiBackendAccessStore(throwing);
  assert.equal(store.set(CODE), false);
  assert.equal(store.get(), null);
  assert.doesNotThrow(() => store.clear());
});
