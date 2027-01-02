import { isWellFormedAccessCode } from './ai-contract';

/**
 * Where the app finds the LifeOS AI backend (netlify/functions/ai.mts).
 * Internal configuration only: users never see or enter any of this.
 *
 * - Web / installed PWA: same origin as the app (the website runs the same
 *   functions), so nothing to configure.
 * - Android (Capacitor) app: the web view runs from https://localhost, so it
 *   calls the API-only LifeOS AI site below.
 *
 * A build may override the address (public, not a secret):
 *   ng build --define "LIFEOS_AI_BACKEND_URL='https://…'"
 */
declare const LIFEOS_AI_BACKEND_URL: string | undefined;

/**
 * The API-only site's access code (sent as x-lifeos-access). It is never
 * committed: `npm run build:android` and the APK workflow compile it in from
 * the LIFEOS_AI_ACCESS_CODE environment variable / repository secret. The
 * server keeps only its SHA-256, and no server secret (AI_CREDENTIAL_SECRET,
 * …) ever reaches the app.
 */
declare const LIFEOS_AI_ACCESS_CODE: string | undefined;

export const DEFAULT_AI_BACKEND_URL = 'https://lifeos-ssv-api.netlify.app';

export const AI_BACKEND_NATIVE_BASE_URL =
  (typeof LIFEOS_AI_BACKEND_URL === 'string' && nativeBackendBaseUrl(LIFEOS_AI_BACKEND_URL)) || DEFAULT_AI_BACKEND_URL;

export const AI_BACKEND_ACCESS_CODE: string | null =
  typeof LIFEOS_AI_ACCESS_CODE === 'string' && isWellFormedAccessCode(LIFEOS_AI_ACCESS_CODE.trim()) ? LIFEOS_AI_ACCESS_CODE.trim() : null;

/** '' = same origin (web/PWA); the Android app always uses the API-only site. */
export function aiBackendBaseUrl(isNative: boolean): string {
  return isNative ? AI_BACKEND_NATIVE_BASE_URL : '';
}

/**
 * A plain https:// origin, or null. HTTPS only — credentials pass through it —
 * and no credentials, path or query.
 */
export function nativeBackendBaseUrl(configured: string): string | null {
  const value = configured.trim();
  if (!value) return null;

  try {
    const url = new URL(value);
    const plainOrigin = !url.username && !url.password && !url.search && !url.hash && (url.pathname === '/' || url.pathname === '');
    return url.protocol === 'https:' && plainOrigin ? url.origin : null;
  } catch {
    return null;
  }
}
