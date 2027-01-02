/**
 * Tests for pasted-key handling, the monthly analysis and trip summary
 * payloads, and how their AI answers are validated.
 * Run with: npm run test:app
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { AI_ERROR_CODES, detectKeyProvider, normalizeApiKeyInput } from '../ai-contract';
import { AiBackendClient } from '../ai-backend-client';
import { AiConnectionManager } from '../ai-connection-manager';
import { AiConnectionStorage } from '../ai-connection-storage';
import { AiRequestError, describeAiError } from '../ai-errors';
import {
  AiOutputError,
  asDataBlock,
  buildMonthlyFacts,
  buildTripSummaryInput,
  localMonthlyAnalysis,
  monthlyFactsFingerprint,
  parseMonthlyAnalysis,
  parseTripSummary,
} from '../insight-payloads';
import type { Transaction } from '../../models/transaction.model';
import type { Trip } from '../../models/trip.model';
import { computeTripFinancials } from '../../utilities/trip.util';

const INR = { code: 'INR', symbol: '₹' };

function tx(partial: Partial<Transaction> & Pick<Transaction, 'id' | 'amount' | 'date'>): Transaction {
  return {
    type: 'expense',
    category: 'Food',
    description: 'item',
    isDemo: false,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...partial,
  } as Transaction;
}

function memoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() { return map.size; },
    clear: () => map.clear(),
    getItem: (k: string) => map.get(k) ?? null,
    key: (i: number) => [...map.keys()][i] ?? null,
    removeItem: (k: string) => void map.delete(k),
    setItem: (k: string, v: string) => void map.set(k, v),
  };
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

function manager(respond: (path: string, body: Record<string, unknown>) => Response | Promise<Response>, fetchImpl?: typeof fetch) {
  const sent: { path: string; body: Record<string, unknown> }[] = [];
  const mem = memoryStorage();
  const client = new AiBackendClient({
    baseUrl: '',
    isOnline: () => true,
    timeoutMs: 200,
    fetch:
      fetchImpl ??
      ((async (url: string, init: RequestInit) => {
        const call = { path: url.replace('/api/ai/', '').split('?')[0], body: JSON.parse(String(init.body)) };
        sent.push(call);
        return respond(call.path, call.body);
      }) as unknown as typeof fetch),
  });
  return { m: new AiConnectionManager(new AiConnectionStorage(mem), client), sent, mem };
}

const connectOk = (body: Record<string, unknown>) =>
  json(200, { success: true, provider: body['provider'], credential: 'sealed', keyHint: 'sk-ant-••••••••1234', verified: true });

// ---- Pasted keys --------------------------------------------------------------------------

test('keys: normalizeApiKeyInput removes only what copying adds', () => {
  const key = 'sk-ant-api03-AbC123_def-456';
  for (const pasted of [
    key,
    `  ${key}\n`,
    `\u200B${key}\u200C`,
    `\uFEFF${key}`,
    `"${key}"`,
    `'${key}'`,
    `\u201C${key}\u201D`,
    `Bearer ${key}`,
    `ANTHROPIC_API_KEY=${key}`,
    `export ANTHROPIC_API_KEY="${key}"`,
    `GEMINI_API_KEY: ${key}`,
    `\u00A0${key}\u00A0`,
    `${key};`,
  ]) {
    assert.equal(normalizeApiKeyInput(pasted), key, JSON.stringify(pasted));
  }
  assert.equal(normalizeApiKeyInput('   '), '');
  // The key's own characters are never changed.
  assert.equal(normalizeApiKeyInput('AIzaSy-Ab_c=d'), 'AIzaSy-Ab_c=d');
});

test('keys: detectKeyProvider recognises well-known prefixes and never guesses otherwise', () => {
  assert.equal(detectKeyProvider('sk-ant-api03-abcdefghijklmnop'), 'anthropic');
  assert.equal(detectKeyProvider('AIzaSyA1234567890abcdefghijklmnopq'), 'gemini');
  assert.equal(detectKeyProvider('sk-proj-abcdefghijklmnopqrstuv'), null, 'OpenAI keys are not a LifeOS provider');
  assert.equal(detectKeyProvider('some-unknown-format-key'), null);
  assert.equal(detectKeyProvider('AIza'), null);
});

test('keys: a key for another provider is caught on the device and never sent', async () => {
  const { m, sent } = manager((_p, b) => connectOk(b));
  const result = await m.saveKey('gemini', 'sk-ant-api03-abcdefghijklmnopqrstu');
  assert.equal(result.errorCode, 'KEY_PROVIDER_MISMATCH');
  assert.equal(sent.length, 0, 'the key did not leave the device');
  assert.equal(m.state.providers.gemini, undefined, 'nothing was saved');
});

test('keys: the backend receives the cleaned key, and no raw key is kept on the device', async () => {
  const key = 'sk-ant-api03-abcdefghijklmnopqrstuv';
  const { m, sent, mem } = manager((_p, b) => connectOk(b));
  const result = await m.saveKey('anthropic', `\u200B"Bearer ${key}"`);
  assert.equal(result.errorCode, null);
  assert.equal(sent[0].body['apiKey'], key);
  const stored = JSON.stringify(Object.fromEntries(Array.from({ length: mem.length }, (_, i) => [mem.key(i), mem.getItem(mem.key(i)!)])));
  assert.ok(!stored.includes(key), 'the raw key is not in storage');
});

test('keys: CREDENTIAL_EXPIRED marks the saved key for re-entry with its own message', async () => {
  const { m } = manager((path, b) =>
    path === 'connect' ? connectOk(b) : json(401, { success: false, errorCode: 'CREDENTIAL_EXPIRED' }),
  );
  await m.saveKey('anthropic', 'sk-ant-api03-abcdefghijklmnopqrstuv');
  await assert.rejects(m.extract('monthly_analysis', [asDataBlock({})]), (e: unknown) => e instanceof AiRequestError && e.code === 'CREDENTIAL_EXPIRED');
  assert.equal(m.state.providers.anthropic?.status, 'failed');
  const view = describeAiError('CREDENTIAL_EXPIRED');
  assert.equal(view.action, 'check-key');
  assert.ok(!/check your api key/i.test(view.message), 'a correct key is not blamed');
  assert.ok(AI_ERROR_CODES.includes('CREDENTIAL_EXPIRED') && AI_ERROR_CODES.includes('KEY_PROVIDER_MISMATCH'));
});

// ---- AI request outcomes for analysis ----------------------------------------------------------

test('analysis requests: success, provider error, empty response, network failure and timeout', async () => {
  const ok = manager((path, b) => (path === 'connect' ? connectOk(b) : json(200, { success: true, message: '{"observations":["x"]}' })));
  await ok.m.saveKey('anthropic', 'sk-ant-api03-abcdefghijklmnopqrstuv');
  const reply = await ok.m.extract('monthly_analysis', [asDataBlock({ a: 1 })]);
  assert.deepEqual(parseMonthlyAnalysis(reply).observations, ['x']);
  assert.equal(ok.sent[1].body['task'], 'monthly_analysis');

  for (const [errorCode, status] of [['PROVIDER_ERROR', 502], ['EMPTY_RESPONSE', 502], ['RATE_LIMITED', 429]] as const) {
    const h = manager((path, b) => (path === 'connect' ? connectOk(b) : json(status, { success: false, errorCode })));
    await h.m.saveKey('anthropic', 'sk-ant-api03-abcdefghijklmnopqrstuv');
    await assert.rejects(h.m.extract('trip_summary', [asDataBlock({})]), (e: unknown) => e instanceof AiRequestError && e.code === errorCode);
    assert.equal(h.m.state.providers.anthropic?.status, 'connected', `${errorCode} does not blame the key`);
  }

  let calls = 0;
  const net = manager(() => json(200, {}), (async (_url: string, init: RequestInit) => {
    calls++;
    const body = JSON.parse(String(init.body));
    if (calls === 1) return connectOk(body);
    throw new TypeError('Failed to fetch');
  }) as unknown as typeof fetch);
  await net.m.saveKey('anthropic', 'sk-ant-api03-abcdefghijklmnopqrstuv');
  await assert.rejects(net.m.extract('monthly_analysis', [asDataBlock({})]), (e: unknown) => e instanceof AiRequestError && e.code === 'NETWORK_ERROR');

  let n = 0;
  const slow = manager(() => json(200, {}), ((url: string, init: RequestInit) => {
    n++;
    if (n === 1) return Promise.resolve(connectOk(JSON.parse(String(init.body))));
    return new Promise((_resolve, reject) => {
      init.signal?.addEventListener('abort', () => reject(init.signal?.reason ?? new DOMException('aborted', 'AbortError')));
    });
  }) as unknown as typeof fetch);
  await slow.m.saveKey('anthropic', 'sk-ant-api03-abcdefghijklmnopqrstuv');
  await assert.rejects(slow.m.extract('monthly_analysis', [asDataBlock({})]), (e: unknown) => e instanceof AiRequestError && e.code === 'TIMEOUT');
});

// ---- Parsing AI answers -----------------------------------------------------------------------

test('parsing: monthly analysis accepts fenced JSON, trims bullets, caps lengths and counts', () => {
  const long = 'x'.repeat(500);
  const parsed = parseMonthlyAnalysis(
    '```json\n{"observations":["- Food is high","2. Rent steady","a","b","c","d"],"unusual":[42,"' + long + '"],"savings":[]}\n```',
  );
  assert.deepEqual(parsed.observations.slice(0, 2), ['Food is high', 'Rent steady']);
  assert.equal(parsed.observations.length, 5);
  assert.equal(parsed.unusual.length, 1);
  assert.ok(parsed.unusual[0].length <= 320);
});

test('parsing: unusable answers are rejected, never shown', () => {
  for (const bad of ['', 'Sorry, I cannot help', '{"observations":[],"unusual":[],"savings":[]}', '[1,2]', '{bad json}']) {
    assert.throws(() => parseMonthlyAnalysis(bad), AiOutputError, JSON.stringify(bad));
  }
  assert.throws(() => parseTripSummary('{"narrative":"","highlights":["a"]}'), AiOutputError);
  const trip = parseTripSummary('Here you go: {"narrative":"You went to Goa.","highlights":["Beach"],"financialAnalysis":["Food led"],"savingTips":"not a list"}');
  assert.equal(trip.narrative, 'You went to Goa.');
  assert.deepEqual(trip.savingTips, []);
});

// ---- Monthly facts and on-device observations -------------------------------------------------

const DEC = [
  tx({ id: 'a', amount: 1200, date: '2026-12-02', category: 'Food' }),
  tx({ id: 'b', amount: 300, date: '2026-12-05', category: 'Snacks' }),
  tx({ id: 'c', amount: 9000, date: '2026-12-10', category: 'Room Rent' }),
  tx({ id: 'd', amount: 400, date: '2026-12-12', category: 'Food' }),
  tx({ id: 'e', amount: 50000, date: '2026-12-01', type: 'income', category: 'Salary' }),
  tx({ id: 'f', amount: 999, date: '2026-12-25', category: 'Food' }), // after "today": excluded
  tx({ id: 'p1', amount: 600, date: '2026-11-03', category: 'Food' }),
  tx({ id: 'p2', amount: 9000, date: '2026-11-10', category: 'Room Rent' }),
  tx({ id: 'p3', amount: 700, date: '2026-11-28', category: 'Food' }), // outside the same-days window
];
const TODAY = new Date(2026, 11, 21);

test('monthly facts: month-to-date totals compare with the same days of the previous month', () => {
  const f = buildMonthlyFacts(DEC, '2026-12', INR, TODAY);
  assert.equal(f.monthToDate, true);
  assert.equal(f.daysCovered, 21);
  assert.equal(f.totals.expenses, 10900);
  assert.equal(f.totals.income, 50000);
  assert.equal(f.totals.expenseCount, 4);
  assert.equal(f.previousMonth.expensesSamePeriod, 9600);
  assert.equal(f.previousMonth.expensesFullMonth, 10300);
  assert.equal(f.categories[0].category, 'Room Rent');
  const food = f.categories.find((c) => c.category === 'Food')!;
  assert.deepEqual([food.amount, food.count, food.previousSamePeriod], [1600, 2, 600]);
  assert.equal(f.largestExpenses[0].amount, 9000);
});

test('monthly facts: carry no descriptions, notes, merchants or ids to the AI', () => {
  const withText = DEC.map((t) => ({ ...t, description: 'SECRET-DESC', notes: 'SECRET-NOTE', merchant: 'SECRET-SHOP' }));
  const payload = JSON.stringify(asDataBlock(buildMonthlyFacts(withText, '2026-12', INR, TODAY)));
  assert.ok(!payload.includes('SECRET'));
  assert.ok(!payload.includes('"a"') && !payload.includes('"id"'));
});

test('monthly facts: fingerprint changes when the data changes', () => {
  const a = monthlyFactsFingerprint(buildMonthlyFacts(DEC, '2026-12', INR, TODAY));
  const b = monthlyFactsFingerprint(buildMonthlyFacts([...DEC, tx({ id: 'z', amount: 1, date: '2026-12-15' })], '2026-12', INR, TODAY));
  assert.notEqual(a, b);
  assert.equal(a, monthlyFactsFingerprint(buildMonthlyFacts(DEC, '2026-12', INR, TODAY)));
});

test('local analysis: every point quotes real figures; nothing for an empty month', () => {
  const local = localMonthlyAnalysis(buildMonthlyFacts(DEC, '2026-12', INR, TODAY));
  assert.ok(local.observations[0].includes('4 expenses'));
  assert.ok(local.observations.some((o) => o.includes('Room Rent')));
  assert.ok(local.observations.some((o) => o.includes('up') && o.includes('first 21 days')));
  assert.ok(local.savings.some((s) => s.includes('Food')), 'Food grew vs last month and is controllable');
  const empty = localMonthlyAnalysis(buildMonthlyFacts([], '2026-12', INR, TODAY));
  assert.deepEqual(empty, { observations: [], unusual: [], savings: [] });
});

// ---- Trip summary input -------------------------------------------------------------------------

test('trip summary input: trip texts and own transactions only, no notes or other trips', () => {
  const trip: Trip = {
    id: 't1', title: 'Goa', location: 'Goa', startDate: '2026-12-10', endDate: '2026-12-12', status: 'completed',
    initialCash: 5000, initialOnline: 10000, members: ['Ravi'], roadmap: [{ id: 'r', title: 'Baga beach' }],
    memories: [{ id: 'm', text: 'Sunset at Chapora', createdAt: 'x' }], links: [], createdAt: 'x', updatedAt: 'x',
  };
  const list = [
    tx({ id: 'x1', amount: 800, date: '2026-12-10', tripId: 't1', paymentMethod: 'Cash', description: 'Fish thali', notes: 'PRIVATE', tripMemory: 'Best meal' }),
    tx({ id: 'x2', amount: 300, date: '2026-12-11', tripId: 't1', paymentMethod: 'UPI', description: 'Scooter fuel', specialNotes: 'PRIVATE' }),
    tx({ id: 'x3', amount: 999, date: '2026-12-11', tripId: 'other', description: 'OTHER-TRIP' }),
  ];
  const input = buildTripSummaryInput(trip, computeTripFinancials(trip, list, []), list, INR);
  const text = JSON.stringify(input);
  assert.ok(text.includes('Sunset at Chapora') && text.includes('Best meal') && text.includes('Baga beach'));
  assert.ok(!text.includes('PRIVATE') && !text.includes('OTHER-TRIP'));
  const spending = input['spending'] as { totalExpenses: number; cash: number; online: number };
  assert.deepEqual([spending.totalExpenses, spending.cash, spending.online], [1100, 800, 300]);
});
