import { nativeBackendBaseUrl } from './ai-backend.config';

/**
 * Where the native (Android) app sends AI requests.
 *
 * Why this exists: the Android web view runs at https://localhost, so it can't
 * use the website's relative /api/ai/* routes. Previously the address could
 * only be compiled in with `ng build --define LIFEOS_AI_BACKEND_URL=…`, which
 * only the GitHub workflow did (and only when a repository variable was set):
 * an APK built with `npm run build` + `cap sync` had no AI backend at all, and
 * nothing on the phone could fix it. Now the address can also be entered on
 * the phone (Info → AI → Backend access); a build-time address remains the
 * default.
 *
 * The address is public (it's a website URL, not a secret). It must be a
 * plain https:// origin — the access code and sealed credentials travel to it.
 */
export const AI_BACKEND_URL_STORAGE_KEY = 'lifeos.ai.backendUrl.v1';

export type BackendUrlSource = 'device' | 'build' | 'none';

export interface ResolvedBackend {
  /** '' = same origin (web/PWA). null = native app with no backend address. */
  baseUrl: string | null;
  source: BackendUrlSource | 'same-origin';
}

export class AiBackendEndpointStore {
  constructor(private readonly storage: Storage | null) {}

  get(): string | null {
    try {
      return nativeBackendBaseUrl(this.storage?.getItem(AI_BACKEND_URL_STORAGE_KEY) ?? '');
    } catch {
      return null;
    }
  }

  /** Saves a valid https:// origin (a trailing slash is fine). Returns the normalized origin, or null. */
  set(input: string): string | null {
    const origin = parseBackendUrl(input);
    if (!origin || !this.storage) return null;

    try {
      this.storage.setItem(AI_BACKEND_URL_STORAGE_KEY, origin);
      return origin;
    } catch {
      return null;
    }
  }

  clear(): void {
    try {
      this.storage?.removeItem(AI_BACKEND_URL_STORAGE_KEY);
    } catch {
      // Nothing saved to remove.
    }
  }
}

/**
 * "lifeos-api.netlify.app", "https://lifeos-api.netlify.app/" → the origin.
 * A bare host gets https://. http://, paths, queries and credentials are refused.
 */
export function parseBackendUrl(input: string): string | null {
  const value = input.trim();
  if (!value) return null;
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(value) ? value : `https://${value}`;
  return nativeBackendBaseUrl(withScheme.replace(/\/+$/, ''));
}

/**
 * Web/PWA: same origin. Native app: the address saved on the device, else the
 * one compiled into the build, else none (requests then fail with
 * BACKEND_UNAVAILABLE, which tells the user where to enter it).
 */
export function resolveBackend(isNative: boolean, deviceUrl: string | null, buildUrl: string | null = nativeBackendBaseUrl()): ResolvedBackend {
  if (!isNative) return { baseUrl: '', source: 'same-origin' };
  if (deviceUrl) return { baseUrl: deviceUrl, source: 'device' };
  if (buildUrl) return { baseUrl: buildUrl, source: 'build' };
  return { baseUrl: null, source: 'none' };
}
