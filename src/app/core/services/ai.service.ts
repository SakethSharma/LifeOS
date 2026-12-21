import { DestroyRef, Injectable, computed, inject, signal } from '@angular/core';
import { Capacitor, CapacitorHttp } from '@capacitor/core';
import type {
  AiChatTurn,
  AiContentBlock,
  AiErrorCode,
  AiExtractTask,
  AiFinancialContext,
  AiModelInfo,
  AiProviderChoice,
  AiProviderId,
} from '../ai/ai-contract';
import { AiBackendClient } from '../ai/ai-backend-client';
import type { AiRequestLogEntry } from '../ai/ai-backend-client';
import { AiBackendEndpointStore, resolveBackend } from '../ai/ai-backend-endpoint';
import type { ResolvedBackend } from '../ai/ai-backend-endpoint';
import { diagnoseAiConnection } from '../ai/ai-diagnostics';
import type { Diagnosis, NativeHttpResponse } from '../ai/ai-diagnostics';
import { OLLAMA_PROVIDER } from '../ai/ai-contract';
import { AiBackendAccessStore } from '../ai/ai-backend-access';
import { AiConnectionStorage } from '../ai/ai-connection-storage';
import { AiConnectionManager } from '../ai/ai-connection-manager';
import type { AiConnectionsState, ModelListResult, ProviderConnectionView, SaveKeyResult } from '../ai/ai-connection-manager';
import { OllamaClient } from '../ai/ollama-client';
import { getBillingUrl } from '../ai/ai-provider-guides';

export type AiConnectionState = 'not_configured' | 'testing' | 'connected' | 'not_tested' | 'error';

export interface AiConnectionStatus {
  state: AiConnectionState;
  errorCode?: AiErrorCode;
}

/**
 * The single AI entry point for the whole app — AI Insights and the salary
 * document reader share the same connections and the same active provider.
 * Components never see endpoints or credentials; they get text back or an
 * AiRequestError.
 */
@Injectable({ providedIn: 'root' })
export class AiService {
  private readonly stateSignal = signal<AiConnectionsState>({ active: null, providers: {}, busy: {} });
  private readonly isNativeApp = Capacitor.isNativePlatform();
  private readonly endpointStore = new AiBackendEndpointStore(safeLocalStorage());
  private readonly backendAccess = new AiBackendAccessStore(safeLocalStorage());

  /** Where AI requests go: same origin (web), or the address on this phone / in this build (Android). */
  readonly backend = signal<ResolvedBackend>(resolveBackend(this.isNativeApp, this.endpointStore.get()));
  /** Last AI requests (route, host, status, outcome, duration only) for diagnostics. */
  readonly requestLog = signal<AiRequestLogEntry[]>([]);

  private readonly manager = new AiConnectionManager(
    new AiConnectionStorage(safeLocalStorage()),
    new AiBackendClient({
      baseUrl: () => this.backend().baseUrl,
      fetch: (input, init) => fetch(input, init),
      isOnline: () => isNavigatorOnline(),
      accessCode: () => this.backendAccess.get(),
      onRequestLog: (entry) => {
        this.requestLog.update((log) => [entry, ...log].slice(0, 20));
        // Sanitized: route, host, status, outcome code, duration. Never headers or bodies.
        if (entry.outcome !== 'ok') console.info('[lifeos-ai] request', entry);
      },
    }),
    (state) => this.stateSignal.set(state),
    undefined,
    new OllamaClient({ fetch: (input, init) => fetch(input, init) }),
  );

  /** Every configured provider (display-safe: masked hint and status only). */
  readonly connections = computed(() => this.stateSignal().providers);
  readonly activeProvider = computed(() => this.stateSignal().active);
  /** The active provider's connection, or null. */
  readonly connection = computed<ProviderConnectionView | null>(() => {
    const { active, providers } = this.stateSignal();
    return active ? (providers[active] ?? null) : null;
  });
  /** Configured providers that can be selected (saved and not rejected). */
  readonly usableProviders = computed(() =>
    (Object.values(this.stateSignal().providers) as ProviderConnectionView[])
      .filter((c) => c.status !== 'failed')
      .map((c) => c.provider),
  );
  /** True when the active provider can be used for requests. */
  readonly isConnected = computed(() => {
    const c = this.connection();
    return !!c && c.status !== 'failed';
  });
  readonly hasAlternativeProvider = computed(() => this.usableProviders().length > 1);

  /** Status of the active provider, for headers and badges. */
  readonly status = computed<AiConnectionStatus>(() => {
    const { active, busy } = this.stateSignal();
    const c = this.connection();

    if (active && busy[active]) return { state: 'testing' };
    if (!c) return { state: 'not_configured' };
    if (c.status === 'failed') return { state: 'error', errorCode: c.lastErrorCode };
    if (c.status === 'not_tested') return { state: 'not_tested', errorCode: c.lastErrorCode };
    return { state: 'connected' };
  });

  readonly online = signal(isNavigatorOnline());

  /** The Android app talks to an explicit backend (normally the API-only site, which needs the owner access code). */
  readonly usesBackendAccessCode = this.isNativeApp;
  readonly hasBackendAccessCode = signal(this.backendAccess.has());

  constructor() {
    this.stateSignal.set(this.manager.state);

    if (typeof window === 'undefined') return;

    const update = () => this.online.set(isNavigatorOnline());
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    inject(DestroyRef).onDestroy(() => {
      window.removeEventListener('online', update);
      window.removeEventListener('offline', update);
    });
  }

  /** Saves the access code on this device only. False when it isn't a well-formed code. */
  saveBackendAccessCode(code: string): boolean {
    const saved = this.usesBackendAccessCode && this.backendAccess.set(code);
    this.hasBackendAccessCode.set(this.backendAccess.has());
    return saved;
  }

  clearBackendAccessCode(): void {
    this.backendAccess.clear();
    this.hasBackendAccessCode.set(false);
  }

  /** Android: saves the AI service address on this phone. Returns the normalized origin, or null if invalid. */
  saveBackendUrl(input: string): string | null {
    if (!this.isNativeApp) return null;
    const saved = this.endpointStore.set(input);
    this.backend.set(resolveBackend(this.isNativeApp, this.endpointStore.get()));
    return saved;
  }

  /** Android: forgets the address entered on this phone (the build's address, if any, applies again). */
  clearBackendUrl(): void {
    this.endpointStore.clear();
    this.backend.set(resolveBackend(this.isNativeApp, null));
  }

  /**
   * "Check connection": finds the first failing step between this device and
   * the AI provider. Sends no key, credential, prompt or financial data.
   */
  diagnose(): Promise<Diagnosis> {
    const active = this.activeProvider();
    return diagnoseAiConnection({
      isNative: this.isNativeApp,
      baseUrl: this.backend().baseUrl,
      isOnline: () => isNavigatorOnline(),
      accessCode: this.backendAccess.get(),
      fetch: (input, init) => fetch(input, init),
      ...(this.isNativeApp ? { nativeGet } : {}),
      testProvider: async () => {
        if (!active || active === OLLAMA_PROVIDER) return 'none';
        return (await this.manager.testProvider(active)) ?? 'ok';
      },
    });
  }

  isBusy(provider: AiProviderChoice): boolean {
    return !!this.stateSignal().busy[provider];
  }

  /** Verifies (when possible) and saves a key for one provider. Other providers are untouched. */
  saveKey(provider: AiProviderId, apiKey: string): Promise<SaveKeyResult> {
    return this.manager.saveKey(provider, apiKey);
  }

  /** Checks (when reachable) and saves the local Ollama server and model. */
  saveOllama(baseUrl: string, model: string): Promise<SaveKeyResult> {
    return this.manager.saveOllama(baseUrl, model);
  }

  /** Models installed on an Ollama server, before or after saving it. */
  listOllamaModels(baseUrl: string): Promise<AiModelInfo[]> {
    return this.manager.listOllamaModels(baseUrl);
  }

  /** Models a configured provider offers. */
  listModels(provider: AiProviderChoice): Promise<ModelListResult> {
    return this.manager.listModels(provider);
  }

  setModel(provider: AiProviderChoice, model: string | null): boolean {
    return this.manager.setModel(provider, model);
  }

  /** Re-checks one provider's saved connection with a real call. */
  testProvider(provider: AiProviderChoice): Promise<AiErrorCode | null> {
    return this.manager.testProvider(provider);
  }

  removeProvider(provider: AiProviderChoice): void {
    this.manager.removeProvider(provider);
  }

  setActiveProvider(provider: AiProviderChoice): boolean {
    return this.manager.setActiveProvider(provider);
  }

  /** Chat with the active provider; resolves with the reply and which provider gave it. */
  chatWithProvider(
    history: AiChatTurn[],
    message: string,
    context: AiFinancialContext | null,
    attachments: AiContentBlock[] = [],
    cancel?: AbortSignal,
  ): Promise<{ text: string; provider: AiProviderChoice }> {
    return this.manager.chat(history, message, context, attachments, cancel);
  }

  async chat(
    history: AiChatTurn[],
    message: string,
    context: AiFinancialContext | null,
    attachments: AiContentBlock[] = [],
    cancel?: AbortSignal,
  ): Promise<string> {
    return (await this.manager.chat(history, message, context, attachments, cancel)).text;
  }

  /** `cancel` stops the request (→ AiRequestError CANCELLED); used by "Stop". */
  extract(task: AiExtractTask, blocks: AiContentBlock[], cancel?: AbortSignal): Promise<string> {
    return this.manager.extract(task, blocks, cancel);
  }

  /**
   * Opens the provider's official billing page in a new tab, leaving LifeOS
   * (and any chat or form state) exactly as it is. The URL comes only from
   * the fixed provider list.
   */
  openBillingPage(provider: AiProviderChoice | null = this.activeProvider()): boolean {
    const url = provider ? getBillingUrl(provider) : null;

    if (!url || typeof window === 'undefined') {
      return false;
    }

    window.open(url, '_blank', 'noopener,noreferrer');
    return true;
  }
}

/** Native HTTP (Android): bypasses CORS and reports real network errors (DNS, TLS, timeout). Diagnostics only. */
async function nativeGet(url: string, headers: Record<string, string>): Promise<NativeHttpResponse> {
  const res = await CapacitorHttp.get({ url, headers, connectTimeout: 12_000, readTimeout: 12_000, responseType: 'text' });
  const contentType = Object.entries(res.headers ?? {}).find(([k]) => k.toLowerCase() === 'content-type')?.[1] ?? '';
  return { status: res.status, data: res.data, contentType: String(contentType) };
}

function isNavigatorOnline(): boolean {
  return typeof navigator === 'undefined' ? true : navigator.onLine !== false;
}

function safeLocalStorage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}
