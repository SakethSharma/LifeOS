/**
 * Request handlers for the LifeOS AI backend. Pure functions of
 * (Request, deps) → Response so they run unchanged in Netlify Functions and in
 * plain Node tests.
 *
 * Secret-handling rules enforced here:
 *  - the raw API key is accepted only by /connect and is never returned;
 *  - every other route takes the sealed credential from a header, never a body;
 *  - logs carry only route, provider, error code, HTTP status and duration —
 *    never headers, bodies, prompts, context, or keys;
 *  - error responses carry only a code, never provider text.
 *
 * Two deployments run this code (see README → "Android AI backend"):
 *  - the private website (LIFEOS_SITE_ROLE unset): called same-origin by the
 *    browser app, behind Netlify site protection — unchanged;
 *  - the API-only site (LIFEOS_SITE_ROLE=api): called by the Android app. Every
 *    route needs the owner access code (only its SHA-256 is configured, and it
 *    fails closed when that is missing), CORS allows only the Android app, and
 *    sealed credentials expire.
 */
import type {
  AiChatTurn,
  AiContentBlock,
  AiErrorCode,
  AiExtractTask,
  AiFinancialContext,
  AiProviderId,
} from '../../src/app/core/ai/ai-contract';
import {
  AI_ACCESS_HEADER,
  AI_CREDENTIAL_HEADER,
  AI_LIMITS,
  isAiProviderId,
  isValidModelId,
  isWellFormedAccessCode,
  maskApiKey,
  normalizeApiKeyInput,
  unsupportedAttachmentKinds,
} from '../../src/app/core/ai/ai-contract';
import { isUsableSecret, openCredential, sealCredential } from './credential-seal';
import { CHAT_MAX_TOKENS, EXTRACT_TASKS, buildChatSystemPrompt } from './prompts';
import type { CompletionMessage } from './providers/provider';
import { ProviderFailure } from './providers/provider';
import { getProvider } from './providers/registry';

export type AiSiteRole = 'app' | 'api';

export interface AiBackendEnv {
  credentialSecret: string | undefined;
  timeoutMs: number;
  models: Record<AiProviderId, string>;
  allowedOrigins: string[];
  /** 'api' = the API-only site the Android app calls; 'app' = the website (default). */
  siteRole: AiSiteRole;
  /** Lowercase hex SHA-256 of the owner access code; undefined when unset or malformed. */
  accessCodeHash: string | undefined;
  /** Sealed credentials older than this are refused; null = no limit (the website). */
  credentialMaxAgeMs: number | null;
}

export type SafeLogFields = Record<string, string | number | undefined>;

export interface AiBackendDeps {
  env: AiBackendEnv;
  fetch: typeof fetch;
  log: (event: string, fields: SafeLogFields) => void;
  /** Clock for credential issue/expiry; tests pass a fixed one. */
  now?: () => number;
}

const DEFAULT_ALLOWED_ORIGINS = ['https://localhost', 'capacitor://localhost', 'http://localhost'];
/** The API-only site serves only the Android app, whose web view runs at https://localhost. */
const API_SITE_ALLOWED_ORIGINS = ['https://localhost'];
const DEFAULT_API_CREDENTIAL_MAX_AGE_DAYS = 90;
const DAY_MS = 86_400_000;
const MAX_BODY_BYTES = 6_000_000;
const SUPPORTED_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];

export function readBackendEnv(source: Record<string, string | undefined>): AiBackendEnv {
  const timeout = Number(source['AI_PROVIDER_TIMEOUT_MS']);
  const extraOrigins = (source['AI_ALLOWED_ORIGINS'] ?? '')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);
  const siteRole: AiSiteRole = source['LIFEOS_SITE_ROLE']?.trim() === 'api' ? 'api' : 'app';
  const accessCodeHash = source['AI_ACCESS_CODE_SHA256']?.trim().toLowerCase();
  const maxAgeDays = Number(source['AI_CREDENTIAL_MAX_AGE_DAYS']);

  return {
    credentialSecret: source['AI_CREDENTIAL_SECRET'],
    timeoutMs: Number.isFinite(timeout) && timeout >= 1000 ? timeout : 9000,
    models: {
      openai: source['AI_OPENAI_MODEL']?.trim() || 'gpt-4.1-mini',
      gemini: source['AI_GEMINI_MODEL']?.trim() || 'gemini-flash-latest',
      anthropic: source['AI_ANTHROPIC_MODEL']?.trim() || 'claude-haiku-4-5-20251001',
    },
    allowedOrigins: [...(siteRole === 'api' ? API_SITE_ALLOWED_ORIGINS : DEFAULT_ALLOWED_ORIGINS), ...extraOrigins],
    siteRole,
    accessCodeHash: accessCodeHash && /^[0-9a-f]{64}$/.test(accessCodeHash) ? accessCodeHash : undefined,
    credentialMaxAgeMs:
      siteRole === 'api'
        ? (Number.isFinite(maxAgeDays) && maxAgeDays >= 1 && maxAgeDays <= 365 ? maxAgeDays : DEFAULT_API_CREDENTIAL_MAX_AGE_DAYS) * DAY_MS
        : null,
  };
}

/** Logs a single line of non-sensitive fields. The only logger the backend uses. */
export function safeConsoleLog(event: string, fields: SafeLogFields): void {
  const parts = Object.entries(fields)
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) => `${key}=${value}`);
  console.log(`[lifeos-ai] ${event} ${parts.join(' ')}`.trim());
}

type RouteResult = { status: number; body: Record<string, unknown> };

class RequestFailure extends Error {
  constructor(
    public readonly code: AiErrorCode,
    public readonly status: number,
  ) {
    super(code);
  }
}

// ---- Routes -----------------------------------------------------------------

export function handleConnect(request: Request, deps: AiBackendDeps): Promise<Response> {
  return route('connect', request, deps, async (body) => {
    const provider = requireProvider(body);
    const apiKey = typeof body['apiKey'] === 'string' ? normalizeApiKeyInput(body['apiKey']) : '';

    if (!apiKey) {
      throw new RequestFailure('NOT_CONFIGURED', 400);
    }

    if (apiKey.length > AI_LIMITS.maxApiKeyChars || /\s/.test(apiKey)) {
      throw new RequestFailure('INVALID_KEY', 400);
    }

    const secret = requireSecret(deps);
    let verifyErrorCode: AiErrorCode | undefined;

    try {
      await withTimeout(deps, provider, (call) => getProvider(provider).testConnection(apiKey, call));
    } catch (err) {
      // A rejected key is never saved. Anything else (timeout, provider down,
      // rate limit…) means the check couldn't finish: save it as unverified.
      if (!(err instanceof ProviderFailure) || err.code === 'INVALID_KEY' || err.code === 'PERMISSION_DENIED') {
        throw err;
      }
      verifyErrorCode = err.code;
    }

    const credential = await sealCredential({ provider, apiKey }, secret, now(deps));

    return {
      status: 200,
      body: {
        success: true,
        provider,
        credential,
        keyHint: maskApiKey(apiKey),
        verified: verifyErrorCode === undefined,
        ...(verifyErrorCode ? { verifyErrorCode } : {}),
      },
    };
  });
}

export function handleTest(request: Request, deps: AiBackendDeps): Promise<Response> {
  return route('test', request, deps, async (body) => {
    const { provider, apiKey } = await requireCredential(request, body, deps);

    await withTimeout(deps, provider, (call) => getProvider(provider).testConnection(apiKey, call));

    return { status: 200, body: { success: true, provider } };
  });
}

export function handleModels(request: Request, deps: AiBackendDeps): Promise<Response> {
  return route('models', request, deps, async (body) => {
    const { provider, apiKey } = await requireCredential(request, body, deps);

    const models = await withTimeout(deps, provider, (call) => getProvider(provider).listModels(apiKey, call));

    return { status: 200, body: { success: true, provider, models, defaultModel: deps.env.models[provider] } };
  });
}

export function handleChat(request: Request, deps: AiBackendDeps): Promise<Response> {
  return route('chat', request, deps, async (body) => {
    const message = typeof body['message'] === 'string' ? body['message'].trim() : '';

    if (!message || message.length > AI_LIMITS.maxMessageChars) {
      throw new RequestFailure('INVALID_REQUEST', 400);
    }

    const history = parseHistory(body['history']);
    const context = parseContext(body['context']);
    const attachments = parseAttachments(body['attachments']);
    const model = parseModel(body['model']);
    const { provider, apiKey } = await requireCredential(request, body, deps);
    requireSupportedAttachments(provider, attachments);

    const messages = normalizeTurns([...history, { role: 'user', content: message }]);

    // Files ride along with the newest user message only.
    if (attachments.length > 0) {
      const last = messages[messages.length - 1];
      last.content = [...attachments, { type: 'text', text: String(last.content) }];
    }

    const reply = await withTimeout(deps, provider, (call) =>
      getProvider(provider).complete(
        apiKey,
        { system: buildChatSystemPrompt(context), messages, maxTokens: CHAT_MAX_TOKENS },
        call,
      ),
      model,
      request,
    );

    return { status: 200, body: { success: true, provider, message: reply } };
  });
}

export function handleExtract(request: Request, deps: AiBackendDeps): Promise<Response> {
  return route('extract', request, deps, async (body) => {
    const task = body['task'] as AiExtractTask;
    const taskConfig = Object.prototype.hasOwnProperty.call(EXTRACT_TASKS, task) ? EXTRACT_TASKS[task] : null;

    if (!taskConfig) {
      throw new RequestFailure('INVALID_REQUEST', 400);
    }

    const blocks = parseBlocks(body['blocks']);
    const model = parseModel(body['model']);
    const { provider, apiKey } = await requireCredential(request, body, deps);
    requireSupportedAttachments(provider, blocks);

    const reply = await withTimeout(deps, provider, (call) =>
      getProvider(provider).complete(
        apiKey,
        {
          system: taskConfig.system,
          messages: [{ role: 'user', content: [...blocks, { type: 'text', text: taskConfig.instructions }] }],
          maxTokens: taskConfig.maxTokens,
        },
        call,
      ),
      model,
      request,
      taskConfig.timeoutMs,
    );

    return { status: 200, body: { success: true, provider, message: reply } };
  });
}

/**
 * GET (or POST) /api/ai/health — for the app's connection check. Reports only
 * configuration facts, never values: which deployment this is, whether the
 * credential secret and the access-code hash are set, and (when the request
 * carries one) whether its access code is accepted. No provider is called, no
 * key or body is read. Works without the access code so the app can tell
 * "wrong code" from "wrong address".
 */
export async function handleHealth(request: Request, deps: AiBackendDeps): Promise<Response> {
  const cors = corsHeaders(request, deps.env.allowedOrigins);

  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: cors });
  }

  const headers = { ...cors, 'content-type': 'application/json', 'cache-control': 'no-store' };

  if (request.method !== 'GET' && request.method !== 'POST') {
    return new Response(JSON.stringify({ success: false, errorCode: 'INVALID_REQUEST' }), { status: 405, headers });
  }

  const accessRequired = deps.env.siteRole === 'api';
  const accessConfigured = !!deps.env.accessCodeHash;
  const sent = request.headers.get(AI_ACCESS_HEADER)?.trim() ?? '';
  let accessOk: boolean | null = null;

  if (accessRequired && accessConfigured && sent) {
    accessOk = isWellFormedAccessCode(sent) && constantTimeEqual(await sha256Hex(sent), deps.env.accessCodeHash!);
  }

  deps.log('route=health', { status: 200, ms: 0 });

  return new Response(
    JSON.stringify({
      success: true,
      service: 'lifeos-ai',
      siteRole: deps.env.siteRole,
      credentialSecretConfigured: isUsableSecret(deps.env.credentialSecret),
      accessRequired,
      accessConfigured,
      accessOk,
    }),
    { status: 200, headers },
  );
}

/** Every backend route, by the last segment of /api/ai/<name>. */
export const AI_ROUTE_HANDLERS = {
  health: handleHealth,
  connect: handleConnect,
  test: handleTest,
  models: handleModels,
  chat: handleChat,
  extract: handleExtract,
} as const;

/** Single entry point for the one Netlify function serving all /api/ai/* routes. */
export function handleAiRequest(request: Request, deps: AiBackendDeps): Promise<Response> {
  const name = new URL(request.url).pathname.replace(/\/+$/, '').split('/').pop() ?? '';
  const handler = Object.prototype.hasOwnProperty.call(AI_ROUTE_HANDLERS, name)
    ? AI_ROUTE_HANDLERS[name as keyof typeof AI_ROUTE_HANDLERS]
    : null;

  if (handler) {
    return handler(request, deps);
  }

  return Promise.resolve(
    new Response(JSON.stringify({ success: false, errorCode: 'INVALID_REQUEST' }), {
      status: 404,
      headers: { ...corsHeaders(request, deps.env.allowedOrigins), 'content-type': 'application/json', 'cache-control': 'no-store' },
    }),
  );
}

// ---- Plumbing ---------------------------------------------------------------

async function route(
  name: string,
  request: Request,
  deps: AiBackendDeps,
  run: (body: Record<string, unknown>) => Promise<RouteResult>,
): Promise<Response> {
  const cors = corsHeaders(request, deps.env.allowedOrigins);

  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: cors });
  }

  const started = Date.now();
  let result: RouteResult;
  let provider: string | undefined;

  try {
    if (request.method !== 'POST') {
      throw new RequestFailure('INVALID_REQUEST', 405);
    }

    // Before the body is even read: nothing else runs without the access code.
    await requireAccess(request, deps);

    const body = await readBody(request);
    provider = isAiProviderId(body['provider']) ? body['provider'] : undefined;
    result = await run(body);
  } catch (err) {
    result = toErrorResult(err);
  }

  deps.log(`route=${name}`, {
    provider,
    status: result.status,
    errorCode: result.body['success'] === false ? String(result.body['errorCode']) : undefined,
    ms: Date.now() - started,
  });

  return new Response(JSON.stringify(result.body), {
    status: result.status,
    headers: { ...cors, 'content-type': 'application/json', 'cache-control': 'no-store' },
  });
}

const PROVIDER_FAILURE_STATUS: Partial<Record<AiErrorCode, number>> = {
  INVALID_KEY: 401,
  PERMISSION_DENIED: 403,
  QUOTA_EXCEEDED: 402,
  BILLING_NOT_CONFIGURED: 402,
  USAGE_LIMIT: 429,
  RATE_LIMITED: 429,
  UNSUPPORTED_CAPABILITY: 400,
  MODEL_UNAVAILABLE: 400,
  INVALID_REQUEST: 400,
  TIMEOUT: 504,
};

/** Rejects files the selected provider can't read, before any provider call. */
function requireSupportedAttachments(provider: AiProviderId, blocks: AiContentBlock[]): void {
  if (unsupportedAttachmentKinds(provider, blocks).length > 0) {
    throw new RequestFailure('UNSUPPORTED_CAPABILITY', 400);
  }
}

function toErrorResult(err: unknown): RouteResult {
  if (err instanceof RequestFailure) {
    return { status: err.status, body: { success: false, errorCode: err.code } };
  }

  if (err instanceof ProviderFailure) {
    return { status: PROVIDER_FAILURE_STATUS[err.code] ?? 502, body: { success: false, errorCode: err.code } };
  }

  return { status: 500, body: { success: false, errorCode: 'SERVER_ERROR' } };
}

async function readBody(request: Request): Promise<Record<string, unknown>> {
  const declaredLength = Number(request.headers.get('content-length') ?? 0);

  if (declaredLength > MAX_BODY_BYTES) {
    throw new RequestFailure('INVALID_REQUEST', 413);
  }

  const text = await request.text();

  if (text.length > MAX_BODY_BYTES) {
    throw new RequestFailure('INVALID_REQUEST', 413);
  }

  try {
    const parsed: unknown = JSON.parse(text);

    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // fall through
  }

  throw new RequestFailure('INVALID_REQUEST', 400);
}

function requireProvider(body: Record<string, unknown>): AiProviderId {
  if (!isAiProviderId(body['provider'])) {
    throw new RequestFailure('INVALID_REQUEST', 400);
  }

  return body['provider'];
}

function now(deps: AiBackendDeps): number {
  return deps.now ? deps.now() : Date.now();
}

/**
 * API-only site: the request must carry the owner access code. Compared as
 * SHA-256 digests in constant time. Fails closed when the hash isn't configured.
 * The website (siteRole 'app') never checks it.
 */
async function requireAccess(request: Request, deps: AiBackendDeps): Promise<void> {
  if (deps.env.siteRole !== 'api') {
    return;
  }

  const expected = deps.env.accessCodeHash;

  if (!expected) {
    deps.log('config', { problem: 'AI_ACCESS_CODE_SHA256 missing or not 64 hex characters' });
    throw new RequestFailure('SERVER_ERROR', 500);
  }

  const code = request.headers.get(AI_ACCESS_HEADER)?.trim() ?? '';

  if (!isWellFormedAccessCode(code) || !constantTimeEqual(await sha256Hex(code), expected)) {
    throw new RequestFailure('ACCESS_DENIED', 401);
  }
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Both inputs are 64-character hex digests; the loop never exits early. */
function constantTimeEqual(a: string, b: string): boolean {
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  }
  return diff === 0;
}

function requireSecret(deps: AiBackendDeps): string {
  if (!isUsableSecret(deps.env.credentialSecret)) {
    deps.log('config', { problem: 'AI_CREDENTIAL_SECRET missing or shorter than 32 characters' });
    throw new RequestFailure('SERVER_ERROR', 500);
  }

  return deps.env.credentialSecret;
}

async function requireCredential(
  request: Request,
  body: Record<string, unknown>,
  deps: AiBackendDeps,
): Promise<{ provider: AiProviderId; apiKey: string }> {
  const provider = requireProvider(body);
  const token = request.headers.get(AI_CREDENTIAL_HEADER)?.trim();

  if (!token) {
    throw new RequestFailure('NOT_CONFIGURED', 401);
  }

  const secret = requireSecret(deps);
  const opened = await openCredential(token, secret, { maxAgeMs: deps.env.credentialMaxAgeMs, now: now(deps) });

  // A token that no longer opens (expired, tampered, or the secret was
  // rotated) must be re-entered, but that says nothing about the key itself:
  // report it as such, so a correct key isn't blamed. A token sealed for
  // another provider is a wrong key for this request.
  if (!opened) {
    throw new RequestFailure('CREDENTIAL_EXPIRED', 401);
  }

  if (opened.provider !== provider) {
    throw new RequestFailure('INVALID_KEY', 401);
  }

  return opened;
}

async function withTimeout<T>(
  deps: AiBackendDeps,
  provider: AiProviderId,
  run: (call: { fetch: typeof fetch; signal: AbortSignal; model: string }) => Promise<T>,
  model?: string,
  request?: Request,
  /** Longer limit for tasks that write a lot (never shorter than the configured one). */
  timeoutOverrideMs?: number,
): Promise<T> {
  const controller = new AbortController();
  // The app stopped waiting (user tapped Stop): stop the provider call too, where the runtime reports it.
  const onClientGone = () => controller.abort(new DOMException('Client closed the request', 'AbortError'));
  if (request?.signal.aborted) onClientGone();
  request?.signal.addEventListener('abort', onClientGone, { once: true });
  const timer = setTimeout(
    () => controller.abort(new DOMException('Provider request timed out', 'TimeoutError')),
    Math.max(deps.env.timeoutMs, timeoutOverrideMs ?? 0),
  );

  try {
    return await run({ fetch: deps.fetch, signal: controller.signal, model: model ?? deps.env.models[provider] });
  } finally {
    clearTimeout(timer);
    request?.signal.removeEventListener('abort', onClientGone);
  }
}

/** Optional user-chosen model. Restricted to plain ids so it can't alter a provider URL. */
function parseModel(value: unknown): string | undefined {
  if (value === undefined || value === null || value === '') {
    return undefined;
  }

  if (!isValidModelId(value)) {
    throw new RequestFailure('INVALID_REQUEST', 400);
  }

  return value;
}

function parseHistory(value: unknown): AiChatTurn[] {
  if (value === undefined || value === null) {
    return [];
  }

  if (!Array.isArray(value)) {
    throw new RequestFailure('INVALID_REQUEST', 400);
  }

  return value.slice(-AI_LIMITS.maxHistoryTurns).map((entry) => {
    const turn = entry as Partial<AiChatTurn> | null;
    const content = typeof turn?.content === 'string' ? turn.content.trim() : '';

    if (
      (turn?.role !== 'user' && turn?.role !== 'assistant') ||
      !content ||
      content.length > AI_LIMITS.maxHistoryTurnChars
    ) {
      throw new RequestFailure('INVALID_REQUEST', 400);
    }

    return { role: turn.role, content };
  });
}

function parseContext(value: unknown): AiFinancialContext | null {
  if (value === undefined || value === null) {
    return null;
  }

  if (typeof value !== 'object' || Array.isArray(value)) {
    throw new RequestFailure('INVALID_REQUEST', 400);
  }

  if (JSON.stringify(value).length > AI_LIMITS.maxContextChars) {
    throw new RequestFailure('INVALID_REQUEST', 413);
  }

  return value as AiFinancialContext;
}

/** Optional chat attachments: same validation as document extraction, fewer files. */
function parseAttachments(value: unknown): AiContentBlock[] {
  if (value === undefined || value === null || (Array.isArray(value) && value.length === 0)) {
    return [];
  }

  if (Array.isArray(value) && value.length > AI_LIMITS.maxChatAttachments) {
    throw new RequestFailure('INVALID_REQUEST', 400);
  }

  return parseBlocks(value);
}

function parseBlocks(value: unknown): AiContentBlock[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > 4) {
    throw new RequestFailure('INVALID_REQUEST', 400);
  }

  let base64Chars = 0;

  const blocks = value.map((entry): AiContentBlock => {
    const block = entry as Record<string, unknown> | null;

    if (block?.['type'] === 'text' && typeof block['text'] === 'string' && block['text'].trim()) {
      if (block['text'].length > AI_LIMITS.maxExtractTextChars) {
        throw new RequestFailure('INVALID_REQUEST', 413);
      }
      return { type: 'text', text: block['text'] };
    }

    const mediaType = typeof block?.['mediaType'] === 'string' ? block['mediaType'] : '';
    const data = typeof block?.['base64Data'] === 'string' ? block['base64Data'] : '';

    if (!data || !/^[A-Za-z0-9+/=]+$/.test(data)) {
      throw new RequestFailure('INVALID_REQUEST', 400);
    }

    base64Chars += data.length;

    if (block?.['type'] === 'image' && SUPPORTED_IMAGE_TYPES.includes(mediaType)) {
      return { type: 'image', mediaType, base64Data: data };
    }

    if (block?.['type'] === 'document' && mediaType === 'application/pdf') {
      return { type: 'document', mediaType, base64Data: data };
    }

    throw new RequestFailure('INVALID_REQUEST', 400);
  });

  if (base64Chars > AI_LIMITS.maxExtractBase64Chars) {
    throw new RequestFailure('INVALID_REQUEST', 413);
  }

  return blocks;
}

/** Providers expect the first turn to be the user's and roles to alternate. */
export function normalizeTurns(turns: AiChatTurn[]): CompletionMessage[] {
  const result: CompletionMessage[] = [];

  for (const turn of turns) {
    if (result.length === 0 && turn.role !== 'user') {
      continue;
    }

    const last = result[result.length - 1];

    if (last && last.role === turn.role && typeof last.content === 'string') {
      last.content = `${last.content}\n\n${turn.content}`;
    } else {
      result.push({ role: turn.role, content: turn.content });
    }
  }

  return result;
}

function corsHeaders(request: Request, allowedOrigins: string[]): Record<string, string> {
  const origin = request.headers.get('origin');

  if (!origin || !allowedOrigins.includes(origin)) {
    return {};
  }

  return {
    'access-control-allow-origin': origin,
    'access-control-allow-methods': 'GET, POST, OPTIONS',
    'access-control-allow-headers': `content-type, ${AI_CREDENTIAL_HEADER}, ${AI_ACCESS_HEADER}`,
    'access-control-max-age': '600',
    vary: 'Origin',
  };
}
