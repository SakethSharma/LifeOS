import type { AiErrorCode } from './ai-contract';
import { AI_ACCESS_HEADER, isWellFormedAccessCode } from './ai-contract';
import { describeAiError } from './ai-errors';

/**
 * "Check connection": walks the request path from this device to the LifeOS
 * AI service one step at a time and names the first step that fails, instead
 * of one generic "check your API key".
 *
 *   1. Address    — is a backend address known? (Android needs an explicit one)
 *   2. Internet   — is the device online?
 *   3. Reach      — DNS, TLS certificate, connection, and whether the address
 *                   answers as LifeOS AI at all (or with a password page).
 *                   On Android this uses native HTTP, which reports the real
 *                   cause; the web view's fetch only says "Failed to fetch".
 *   4. App access — can the app's web view call it (CORS)?
 *   5. Server     — is the server configured (credential secret, access hash)?
 *   6. Access code
 *   7. AI provider — the saved key / credential, via the normal test route.
 *
 * Privacy: requests carry only the access-code header (to the configured
 * HTTPS address) — no key, credential, prompt or financial data. Results hold
 * host names and outcome codes only.
 */

export type DiagnosisCode =
  | 'OK'
  | 'NO_BACKEND_URL'
  | 'OFFLINE'
  | 'DNS_FAILURE'
  | 'TLS_FAILURE'
  | 'CONNECT_TIMEOUT'
  | 'UNREACHABLE'
  | 'SITE_PROTECTED'
  | 'NOT_LIFEOS_BACKEND'
  | 'CORS_BLOCKED'
  | 'SERVER_SECRET_MISSING'
  | 'SERVER_ACCESS_NOT_CONFIGURED'
  | 'ACCESS_CODE_MISSING'
  | 'ACCESS_CODE_REJECTED'
  | 'NO_PROVIDER'
  | 'PROVIDER_ERROR';

export type StepId = 'address' | 'internet' | 'reach' | 'app-access' | 'server' | 'access-code' | 'provider';
export type StepState = 'ok' | 'fail' | 'warn' | 'skipped';

export interface DiagnosisStep {
  id: StepId;
  label: string;
  state: StepState;
  detail: string;
}

export interface Diagnosis {
  ok: boolean;
  code: DiagnosisCode;
  /** For PROVIDER_ERROR: the provider/credential error code. */
  providerCode?: AiErrorCode;
  title: string;
  message: string;
  host: string | null;
  steps: DiagnosisStep[];
}

/** The /api/ai/health answer (netlify/ai/handlers.ts handleHealth). */
export interface BackendHealth {
  success: true;
  service: 'lifeos-ai';
  siteRole: 'app' | 'api';
  credentialSecretConfigured: boolean;
  accessRequired: boolean;
  accessConfigured: boolean;
  accessOk: boolean | null;
}

export interface NativeHttpResponse {
  status: number;
  data: unknown;
  contentType: string;
}

export interface DiagnosisDeps {
  isNative: boolean;
  /** '' = same origin; null = no address. */
  baseUrl: string | null;
  isOnline: () => boolean;
  accessCode: string | null;
  /** The web view's fetch (CORS applies). */
  fetch: typeof fetch;
  /** Native HTTP GET (Android): no CORS, real network error names. Throws { code, message } on failure. */
  nativeGet?: (url: string, headers: Record<string, string>) => Promise<NativeHttpResponse>;
  /** Tests the active provider through the backend. 'none' = no provider connected. */
  testProvider?: () => Promise<AiErrorCode | 'ok' | 'none'>;
  timeoutMs?: number;
}

const LABELS: Record<StepId, string> = {
  address: 'AI service address',
  internet: 'Internet connection',
  reach: 'Reach the AI service',
  'app-access': 'App allowed to call it',
  server: 'Server set up',
  'access-code': 'Access code',
  provider: 'AI provider key',
};

const STEP_ORDER: StepId[] = ['address', 'internet', 'reach', 'app-access', 'server', 'access-code', 'provider'];

export async function diagnoseAiConnection(deps: DiagnosisDeps): Promise<Diagnosis> {
  const steps = new Map<StepId, DiagnosisStep>();
  const set = (id: StepId, state: StepState, detail: string) => steps.set(id, { id, label: LABELS[id], state, detail });
  const host = hostOf(deps.baseUrl);
  const finish = (code: DiagnosisCode, providerCode?: AiErrorCode): Diagnosis => {
    for (const id of STEP_ORDER) if (!steps.has(id)) set(id, 'skipped', 'Not checked');
    const copy = diagnosisCopy(code, host, providerCode);
    return { ok: code === 'OK', code, ...(providerCode ? { providerCode } : {}), ...copy, host, steps: STEP_ORDER.map((id) => steps.get(id)!) };
  };

  // 1. Address
  if (deps.baseUrl === null) {
    set('address', 'fail', 'No address set on this phone or in this build');
    return finish('NO_BACKEND_URL');
  }
  set('address', 'ok', deps.baseUrl === '' ? 'Same website as the app' : host!);

  // 2. Internet
  if (!deps.isOnline()) {
    set('internet', 'fail', 'This device is offline');
    return finish('OFFLINE');
  }
  set('internet', 'ok', 'Online');

  const healthUrl = `${deps.baseUrl}/api/ai/health`;
  const accessHeaders: Record<string, string> =
    deps.baseUrl.startsWith('https://') && isWellFormedAccessCode(deps.accessCode) ? { [AI_ACCESS_HEADER]: deps.accessCode } : {};
  let health: BackendHealth | null = null;

  // 3. Reach — native HTTP on Android (names DNS/TLS/timeout), else fetch.
  if (deps.isNative && deps.nativeGet) {
    let res: NativeHttpResponse;
    try {
      res = await deps.nativeGet(healthUrl, accessHeaders);
    } catch (err) {
      const code = classifyNativeError(err);
      set('reach', 'fail', NATIVE_FAILURE_DETAIL[code]);
      return finish(code);
    }
    const verdict = interpretHealth(res.status, res.data, res.contentType);
    if (verdict.kind !== 'health') {
      set('reach', 'fail', verdict.detail);
      return finish(verdict.code);
    }
    health = verdict.health;
    set('reach', 'ok', `Answered as LifeOS AI (${health.siteRole === 'api' ? 'API-only site' : 'website'})`);

    // 4. The same request from the web view: only CORS can make this one fail now.
    try {
      await webGet(deps, healthUrl, accessHeaders);
      set('app-access', 'ok', 'Allowed');
    } catch {
      set('app-access', 'fail', 'Blocked by the browser security check (CORS)');
      return finish('CORS_BLOCKED');
    }
  } else {
    let res: Response;
    try {
      res = await webGet(deps, healthUrl, accessHeaders);
    } catch (err) {
      const timedOut = (err as { name?: string } | null)?.name === 'TimeoutError';
      set('reach', 'fail', timedOut ? 'No answer in time' : 'No connection (address, DNS, certificate or CORS)');
      return finish(timedOut ? 'CONNECT_TIMEOUT' : 'UNREACHABLE');
    }
    const data = await res.json().catch(() => null);
    const verdict = interpretHealth(res.status, data, res.headers.get('content-type') ?? '');
    if (verdict.kind !== 'health') {
      set('reach', 'fail', verdict.detail);
      return finish(verdict.code);
    }
    health = verdict.health;
    set('reach', 'ok', 'Answered as LifeOS AI');
    set('app-access', 'ok', 'Allowed');
  }

  // 5. Server configuration
  if (!health.credentialSecretConfigured) {
    set('server', 'fail', 'AI_CREDENTIAL_SECRET is not set on the server');
    return finish('SERVER_SECRET_MISSING');
  }
  if (health.accessRequired && !health.accessConfigured) {
    set('server', 'fail', 'AI_ACCESS_CODE_SHA256 is not set on the server');
    return finish('SERVER_ACCESS_NOT_CONFIGURED');
  }
  set(
    'server',
    deps.isNative && health.siteRole === 'app' ? 'warn' : 'ok',
    deps.isNative && health.siteRole === 'app' ? 'This is the website deployment; the API-only site is recommended for the app' : 'Configured',
  );

  // 6. Access code
  if (health.accessRequired) {
    if (!isWellFormedAccessCode(deps.accessCode)) {
      set('access-code', 'fail', 'Not entered on this phone');
      return finish('ACCESS_CODE_MISSING');
    }
    if (health.accessOk !== true) {
      set('access-code', 'fail', 'Not accepted by the server');
      return finish('ACCESS_CODE_REJECTED');
    }
    set('access-code', 'ok', 'Accepted');
  } else {
    set('access-code', 'ok', 'Not needed for this address');
  }

  // 7. Provider key, through the real test route
  const provider = deps.testProvider ? await deps.testProvider() : 'none';
  if (provider === 'none') {
    set('provider', 'skipped', 'No AI provider connected yet');
    return finish('NO_PROVIDER');
  }
  if (provider !== 'ok') {
    set('provider', 'fail', describeAiError(provider).title);
    return finish('PROVIDER_ERROR', provider);
  }
  set('provider', 'ok', 'Key works');
  return finish('OK');
}

type HealthVerdict = { kind: 'health'; health: BackendHealth } | { kind: 'fail'; code: DiagnosisCode; detail: string };

export function interpretHealth(status: number, data: unknown, contentType: string): HealthVerdict {
  const json = typeof data === 'string' ? safeJson(data) : data;
  if (isHealth(json)) return { kind: 'health', health: json };

  if ((status === 401 || status === 403) && !isLifeOsJson(json)) {
    return { kind: 'fail', code: 'SITE_PROTECTED', detail: `Answered ${status} with a login page, not LifeOS AI` };
  }
  return {
    kind: 'fail',
    code: 'NOT_LIFEOS_BACKEND',
    detail: `Answered ${status}${/html/i.test(contentType) ? ' with a web page' : ''}, not as LifeOS AI`,
  };
}

/** Maps a native HTTP failure (Java exception name + message) to a cause. */
export function classifyNativeError(err: unknown): 'DNS_FAILURE' | 'TLS_FAILURE' | 'CONNECT_TIMEOUT' | 'UNREACHABLE' {
  const e = (err ?? {}) as { code?: unknown; message?: unknown };
  const text = `${typeof e.code === 'string' ? e.code : ''} ${typeof e.message === 'string' ? e.message : ''}`;
  if (/UnknownHost|unable to resolve host|no address associated|ENOTFOUND|EAI_AGAIN/i.test(text)) return 'DNS_FAILURE';
  if (/SSL|certificate|CertPath|trust anchor|handshake|PeerUnverified/i.test(text)) return 'TLS_FAILURE';
  if (/SocketTimeout|timed? ?out|timeout/i.test(text)) return 'CONNECT_TIMEOUT';
  return 'UNREACHABLE';
}

const NATIVE_FAILURE_DETAIL: Record<ReturnType<typeof classifyNativeError>, string> = {
  DNS_FAILURE: 'The address could not be found (DNS)',
  TLS_FAILURE: 'Secure connection failed (certificate / TLS)',
  CONNECT_TIMEOUT: 'No answer in time',
  UNREACHABLE: 'Could not connect',
};

function diagnosisCopy(code: DiagnosisCode, host: string | null, providerCode?: AiErrorCode): { title: string; message: string } {
  const where = host ?? 'the AI service';
  switch (code) {
    case 'OK':
      return { title: 'AI connection works', message: 'Every step from this device to your AI provider succeeded.' };
    case 'NO_BACKEND_URL':
      return {
        title: 'No AI service address',
        message: 'Enter the address of your LifeOS AI service (the API-only Netlify site, e.g. your-api-site.netlify.app) below.',
      };
    case 'OFFLINE':
      return { title: "You're offline", message: 'Connect to the internet and check again.' };
    case 'DNS_FAILURE':
      return { title: 'Address not found', message: `${where} doesn't exist or can't be looked up. Check the spelling, or whether the site was renamed or deleted.` };
    case 'TLS_FAILURE':
      return { title: 'Secure connection failed', message: `The certificate for ${where} wasn't accepted. Check the phone's date and time; on public Wi-Fi, try mobile data.` };
    case 'CONNECT_TIMEOUT':
      return { title: 'No answer in time', message: `${where} didn't answer. Check your connection and try again.` };
    case 'UNREACHABLE':
      return { title: "Couldn't connect", message: `No connection to ${where}. Check the address and your connection.` };
    case 'SITE_PROTECTED':
      return {
        title: 'This address is password-protected',
        message: `${where} answered with a login page. The app must use the API-only LifeOS AI site (LIFEOS_SITE_ROLE=api), not the protected website.`,
      };
    case 'NOT_LIFEOS_BACKEND':
      return {
        title: "This isn't a LifeOS AI service",
        message: `${where} answered, but not as LifeOS AI. Check the address, or redeploy the AI site so it has the latest version.`,
      };
    case 'CORS_BLOCKED':
      return {
        title: 'The service blocks this app',
        message: `${where} is reachable but doesn't allow requests from the LifeOS app (origin https://localhost). Redeploy it with the latest LifeOS backend.`,
      };
    case 'SERVER_SECRET_MISSING':
      return { title: 'Server not set up', message: `${where} has no AI_CREDENTIAL_SECRET. Add it in Netlify → Site configuration → Environment variables and redeploy.` };
    case 'SERVER_ACCESS_NOT_CONFIGURED':
      return { title: 'Server not set up', message: `${where} has no valid AI_ACCESS_CODE_SHA256. Add it in Netlify and redeploy.` };
    case 'ACCESS_CODE_MISSING':
      return { title: 'Access code needed', message: 'Enter your LifeOS access code below.' };
    case 'ACCESS_CODE_REJECTED':
      return { title: 'Access code not accepted', message: "The access code on this phone doesn't match the server's AI_ACCESS_CODE_SHA256. Re-enter it." };
    case 'NO_PROVIDER':
      return { title: 'Service works — no AI provider yet', message: 'The AI service is reachable. Connect an AI provider below to finish.' };
    case 'PROVIDER_ERROR': {
      const view = describeAiError(providerCode ?? 'UNKNOWN_ERROR');
      return { title: view.title, message: view.message };
    }
  }
}

async function webGet(deps: DiagnosisDeps, url: string, headers: Record<string, string>): Promise<Response> {
  return deps.fetch(url, {
    method: 'GET',
    headers,
    cache: 'no-store',
    signal: AbortSignal.timeout(deps.timeoutMs ?? 12_000),
  });
}

function isHealth(value: unknown): value is BackendHealth {
  const v = value as Partial<BackendHealth> | null;
  return !!v && typeof v === 'object' && v.success === true && v.service === 'lifeos-ai';
}

function isLifeOsJson(value: unknown): boolean {
  return !!value && typeof value === 'object' && 'success' in (value as object);
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function hostOf(baseUrl: string | null): string | null {
  if (baseUrl === null) return null;
  if (baseUrl === '') return typeof location !== 'undefined' ? location.host : 'this website';
  try {
    return new URL(baseUrl).host;
  } catch {
    return baseUrl;
  }
}
