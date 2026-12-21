import { isWellFormedAccessCode } from './ai-contract';

/**
 * The owner access code for the API-only AI backend, entered once in the
 * Android app. It is never part of the build: the APK only knows the backend's
 * public address, and the backend only knows the code's SHA-256.
 *
 * Stored in the app's private web storage under its own key, apart from app
 * settings, so it never appears in data exports. Android backup is disabled for
 * this app (AndroidManifest.xml), so it doesn't leave the phone that way.
 * Trade-off, same as the sealed credentials: this is not hardware-backed
 * storage — anyone with debug or root access to this phone could read it.
 */
export const AI_BACKEND_ACCESS_STORAGE_KEY = 'lifeos.ai.backendAccess.v1';

export class AiBackendAccessStore {
  constructor(private readonly storage: Storage | null) {}

  get(): string | null {
    try {
      const value = this.storage?.getItem(AI_BACKEND_ACCESS_STORAGE_KEY) ?? null;
      return isWellFormedAccessCode(value) ? value : null;
    } catch {
      return null;
    }
  }

  has(): boolean {
    return this.get() !== null;
  }

  /** Saves a well-formed code (surrounding spaces trimmed). False if malformed or storage fails. */
  set(code: string): boolean {
    const value = code.trim();

    if (!isWellFormedAccessCode(value) || !this.storage) {
      return false;
    }

    try {
      this.storage.setItem(AI_BACKEND_ACCESS_STORAGE_KEY, value);
      return true;
    } catch {
      return false;
    }
  }

  clear(): void {
    try {
      this.storage?.removeItem(AI_BACKEND_ACCESS_STORAGE_KEY);
    } catch {
      // Nothing saved to remove.
    }
  }
}
