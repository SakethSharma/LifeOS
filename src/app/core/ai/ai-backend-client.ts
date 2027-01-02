import type {
  AiChatRequest,
  AiConnectRequest,
  AiConnectSuccess,
  AiErrorCode,
  AiExtractRequest,
  AiMessageSuccess,
  AiModelsSuccess,
  AiProviderId,
  AiTestSuccess,
} from './ai-contract';
import { AI_ACCESS_HEADER, AI_CREDENTIAL_HEADER, isAiErrorCode, isWellFormedAccessCode } from './ai-contract';
import { AiRequestError, abortCode, requestSignal } from './ai-errors';

/**
 * One finished request, for the connection diagnostics: route, host, status,
 * outcome code and duration. Never headers, bodies, keys, codes or prompts.
 */
export interface AiRequestLogEntry {
  at: number;
  route: string;
  /** Host only ("lifeos-api.netlify.app"), or "same-origin". */
  host: string;
  status: number | null;
  outcome: 'ok' | AiErrorCode;
  ms: number;
}

export interface AiBackendClientOptions {
  /**
   * '' = same origin (the deployed PWA). null = no AI backend configured.
   * A function is read on every request, so an address entered on the phone
   * takes effect immediately.
   */
  baseUrl: string | null | (() => string | null);
  fetch: typeof fetch;
  isOnline: () => boolean;
  timeoutMs?: number;
  /**
   * Owner access code for the API-only backend (Android app). Sent only when
   * `baseUrl` is an explicit https:// backend — never same-origin, never to Ollama.
   */
  accessCode?: () => string | null;
  /** Sanitized per-request log (see AiRequestLogEntry). */
  onRequestLog?: (entry: AiRequestLogEntry) => void;
}

const DEFAULT_TIMEOUT_MS = 30_000;

/**
 * Tells the Angular service worker (ngsw) to leave AI calls alone. Without it
 * the worker proxies them, and when the real request fails (no connection,
 * blocked by the server, CORS) it answers with an empty "504 Gateway Timeout"
 * of its own, which looked exactly like a slow provider ("That took too
 * long"). A query parameter rather than the ngsw-bypass header, so it adds
 * nothing to the cross-origin preflight.
 */
const SW_BYPASS = '?ngsw-bypass=true';

/**
 * HTTP client for the LifeOS AI backend. The only code in the app that knows
 * endpoint paths or wire formats; everything it throws is an AiRequestError
 * with a user-safe code, never a raw HTTP or provider error.
 */
export class AiBackendClient {
  constructor(private readonly options: AiBackendClientOptions) {}

  /** Sends the raw key once; gets back a sealed credential after a real provider check. */
  connect(request: AiConnectRequest): Promise<AiConnectSuccess> {
    return this.post<AiConnectSuccess>('connect', request, null);
  }

  test(provider: AiProviderId, credential: string): Promise<AiTestSuccess> {
    return this.post<AiTestSuccess>('test', { provider }, credential);
  }

  /** Text-chat models this provider offers to the saved key. */
  models(provider: AiProviderId, credential: string): Promise<AiModelsSuccess> {
    return this.post<AiModelsSuccess>('models', { provider }, credential);
  }

  /** `cancel` aborts the request when the user taps Stop (→ AiRequestError CANCELLED). */
  async chat(request: AiChatRequest, credential: string, cancel?: AbortSignal): Promise<string> {
    return (await this.post<AiMessageSuccess>('chat', request, credential, cancel)).message;
  }

  async extract(request: AiExtractRequest, credential: string, cancel?: AbortSignal): Promise<string> {
    return (await this.post<AiMessageSuccess>('extract', request, credential, cancel)).message;
  }

  private async post<T extends { success: true }>(
    path: string,
    body: unknown,
    credential: string | null,
    cancel?: AbortSignal,
  ): Promise<T> {
    if (cancel?.aborted) {
      throw new AiRequestError('CANCELLED');
    }

    const baseUrl = typeof this.options.baseUrl === 'function' ? this.options.baseUrl() : this.options.baseUrl;

    if (baseUrl === null) {
      this.log(path, '', null, 'BACKEND_UNAVAILABLE', Date.now());
      throw new AiRequestError('BACKEND_UNAVAILABLE');
    }

    const started = Date.now();
    try {
      const result = await this.send<T>(baseUrl, path, body, credential, cancel);
      this.log(path, baseUrl, 200, 'ok', started);
      return result;
    } catch (err) {
      if (err instanceof AiRequestError) {
        this.log(path, baseUrl, err.status ?? null, err.code, started);
      }
      throw err;
    }
  }

  private log(route: string, baseUrl: string, status: number | null, outcome: AiRequestLogEntry['outcome'], started: number): void {
    if (!this.options.onRequestLog) return;
    let host = 'same-origin';
    if (baseUrl) {
      try {
        host = new URL(baseUrl).host;
      } catch {
        host = 'invalid';
      }
    }
    this.options.onRequestLog({ at: Date.now(), route, host, status, outcome, ms: Date.now() - started });
  }

  private async send<T extends { success: true }>(
    baseUrl: string,
    path: string,
    body: unknown,
    credential: string | null,
    cancel?: AbortSignal,
  ): Promise<T> {

    if (!this.options.isOnline()) {
      throw new AiRequestError('OFFLINE');
    }

    const headers: Record<string, string> = { 'content-type': 'application/json' };

    if (credential) {
      headers[AI_CREDENTIAL_HEADER] = credential;
    }

    const accessCode = baseUrl.startsWith('https://') ? this.options.accessCode?.() : null;

    if (isWellFormedAccessCode(accessCode)) {
      headers[AI_ACCESS_HEADER] = accessCode;
    }

    let response: Response;

    try {
      response = await this.options.fetch(`${baseUrl}/api/ai/${path}${SW_BYPASS}`, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: requestSignal(this.options.timeoutMs ?? DEFAULT_TIMEOUT_MS, cancel),
      });
    } catch (err) {
      const aborted = abortCode(err, cancel);

      if (aborted) {
        throw new AiRequestError(aborted);
      }

      // The connection may have dropped mid-request.
      throw new AiRequestError(this.options.isOnline() ? 'NETWORK_ERROR' : 'OFFLINE');
    }

    const payload = await response.json().catch(() => null);

    // Stopped while the body was still arriving: never use a partial answer.
    if (cancel?.aborted) {
      throw new AiRequestError('CANCELLED');
    }

    if (payload && typeof payload === 'object' && 'success' in payload) {
      if (payload.success === true && response.ok) {
        return payload as T;
      }

      if (payload.success === false) {
        const code: unknown = payload.errorCode;
        throw withStatus(new AiRequestError(isAiErrorCode(code) ? code : 'UNKNOWN_ERROR'), response.status);
      }
    }

    throw withStatus(new AiRequestError(statusFallback(response.status)), response.status);
  }
}

/**
 * For responses that aren't from the LifeOS backend at all — it always answers
 * with JSON, so these come from whatever else is serving the app:
 *  - 404/405 with no LifeOS body: the route doesn't exist there (e.g. a plain
 *    static file server rejecting the POST), so the AI backend isn't running.
 *  - 2xx without LifeOS JSON: a page (index.html) was served for an API call.
 *  - 429 without LifeOS JSON: Netlify's own rate limit on the AI routes.
 * Real backend errors — including its own JSON 405 — never reach this.
 */
function withStatus(err: AiRequestError, status: number): AiRequestError {
  err.status = status;
  return err;
}

function statusFallback(status: number): AiErrorCode {
  if (status === 504 || status === 408) return 'TIMEOUT';
  if (status === 429) return 'RATE_LIMITED';
  // 401 without LifeOS JSON: a login in front of the function (Netlify site
  // password protection, basic auth). An unexplained 403 stays UNKNOWN_ERROR.
  if (status === 401) return 'BACKEND_PROTECTED';
  if (status === 404 || status === 405 || (status >= 200 && status < 300)) return 'BACKEND_NOT_RUNNING';
  if (status >= 500) return 'SERVER_ERROR';
  return 'UNKNOWN_ERROR';
}
