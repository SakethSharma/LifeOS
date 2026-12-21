import { Injectable, computed, inject, signal } from '@angular/core';
import { App as CapacitorApp } from '@capacitor/app';
import { TransactionService } from '../../../core/services/transaction.service';
import { SmsImportEngine } from '../engine/sms-import.engine';
import type { SmsPermission, SmsScanOutcome, SmsScanProgress } from '../engine/sms-import.engine';
import { SMS_DISCLOSURE_VERSION, defaultSmsImportState } from '../models/sms-import.model';
import type { SmsHistoryMonths, SmsImportState, SmsMessageRecord, SmsTransactionCandidate } from '../models/sms-import.model';
import { DexieSmsImportStore } from './sms-import.store';
import { NativeSmsInbox } from './sms-inbox.native';

/**
 * The SMS importer for the app: state for the Settings section, the consent
 * record, scans (when the app opens or returns to the foreground, and when the
 * inbox changes while LifeOS is open), review actions, and deleting imported
 * data. Everything runs on this phone; nothing here uses AI or the network.
 *
 * Logging: only outcome codes and counts — never message text, senders,
 * amounts or extracted fields.
 */
@Injectable({ providedIn: 'root' })
export class SmsImportService {
  private transactions = inject(TransactionService);
  private inbox = new NativeSmsInbox();
  private store = new DexieSmsImportStore();
  private engine = new SmsImportEngine(this.inbox, this.store);
  private lifecycleListening = false;
  private stopWatching: (() => Promise<void>) | null = null;

  /** False in a browser / PWA / iOS, and in the "standard" Android build (no SMS permission). */
  readonly available = this.inbox.isAvailable();
  /** Android app without the SMS importer (standard build) — shown differently from a browser. */
  readonly androidWithoutSms = this.inbox.isAndroidApp() && !this.available;

  readonly state = signal<SmsImportState>(defaultSmsImportState());
  readonly permission = signal<SmsPermission>('prompt');
  readonly scanning = signal(false);
  readonly progress = signal<SmsScanProgress | null>(null);
  readonly lastOutcome = signal<SmsScanOutcome | null>(null);
  readonly reviewItems = signal<SmsMessageRecord[]>([]);
  readonly reviewCount = computed(() => this.reviewItems().length);
  /** SMS-imported transactions currently in LifeOS. */
  readonly importedCount = signal(0);

  /** The user accepted the current disclosure text (required before Android is asked). */
  readonly hasConsent = computed(() => {
    const s = this.state();
    return !!s.consentAt && (s.consentVersion ?? 0) >= SMS_DISCLOSURE_VERSION;
  });

  /** The one-time disclosure card on Home: SMS build, not set up, not dismissed. */
  readonly showSetupPrompt = computed(() => this.available && !this.state().onboarded && !this.state().promptDismissedAt);

  /** Loads saved state; called once at app start. Never reads messages by itself. */
  async init(): Promise<void> {
    await this.refreshState();
    if (!this.available) return;

    await this.refreshPermission();

    if (!this.lifecycleListening) {
      this.lifecycleListening = true;
      void CapacitorApp.addListener('resume', () => void this.onResume());
      void CapacitorApp.addListener('pause', () => void this.pauseWatching());
    }
    await this.syncWatching();
  }

  /** App opened: a scan only if enabled, permitted and not run in the last 10 minutes. */
  async scanOnAppOpen(): Promise<void> {
    if (!this.available || !this.state().enabled) return;
    await this.runScan(true);
  }

  /** "Sync now". */
  scanNow(): Promise<void> {
    return this.runScan(false);
  }

  /**
   * The user tapped "Agree" on the in-app disclosure. Recorded with the text's
   * version; Android's permission dialog is only ever shown after this.
   */
  async acceptDisclosure(): Promise<void> {
    const current = await this.store.getState();
    await this.store.saveState({ ...current, consentAt: Date.now(), consentVersion: SMS_DISCLOSURE_VERSION, promptDismissedAt: null });
    await this.refreshState();
  }

  /** "Not now" on the Home prompt: hidden there; still available in Settings. */
  async dismissSetupPrompt(): Promise<void> {
    const current = await this.store.getState();
    await this.store.saveState({ ...current, promptDismissedAt: Date.now() });
    await this.refreshState();
  }

  /**
   * First-time setup, after the disclosure was accepted: asks Android for the
   * permission, then runs the initial import of the chosen period.
   */
  async enable(historyMonths: SmsHistoryMonths): Promise<SmsPermission> {
    if (!this.hasConsent()) throw new Error('SMS disclosure not accepted');

    const permission = await this.requestPermission();
    const current = await this.store.getState();

    await this.store.saveState({ ...current, enabled: permission === 'granted', onboarded: true, historyMonths });
    await this.refreshState();

    if (permission === 'granted') {
      await this.syncWatching();
      await this.runScan(false);
    }
    return permission;
  }

  async requestPermission(): Promise<SmsPermission> {
    if (!this.hasConsent()) throw new Error('SMS disclosure not accepted');
    const permission = await this.inbox.requestPermission().catch((err: unknown) => {
      logSms('permission_request_failed', { code: errorCode(err) });
      return 'denied' as const;
    });
    this.permission.set(permission);
    return permission;
  }

  /** Re-reads the permission (app resumed, or back from Android Settings). */
  async refreshPermission(): Promise<void> {
    if (!this.available) return;
    const permission = await this.inbox.checkPermission().catch((err: unknown) => {
      logSms('permission_check_failed', { code: errorCode(err) });
      return 'denied' as const;
    });
    this.permission.set(permission);
  }

  openAndroidSettings(): Promise<void> {
    return this.inbox.openAppSettings();
  }

  /** Turning it off stops scans and watching; imported transactions stay. */
  async setEnabled(enabled: boolean): Promise<void> {
    const current = await this.store.getState();
    await this.store.saveState({ ...current, enabled });
    await this.refreshState();
    await this.syncWatching();
    if (enabled) await this.scanNow();
  }

  /** A longer period triggers a back-fill of the missing months on the next scan; shorter just limits new discovery. */
  async setHistoryMonths(historyMonths: SmsHistoryMonths): Promise<void> {
    const current = await this.store.getState();
    await this.store.saveState({ ...current, historyMonths });
    await this.refreshState();
    if (current.enabled && historyMonths > current.historyMonths) await this.scanNow();
  }

  async confirmReview(messageKey: string, candidate: SmsTransactionCandidate): Promise<boolean> {
    const tx = await this.engine.confirmReview(messageKey, candidate);
    if (tx) await this.transactions.loadAll();
    await this.refreshReview();
    await this.refreshCount();
    return !!tx;
  }

  async rejectReview(messageKey: string): Promise<void> {
    await this.engine.rejectReview(messageKey);
    await this.refreshReview();
  }

  /** Forgets scan history and review items. Imported transactions are kept (and still de-duplicated). */
  async resetMetadata(): Promise<void> {
    if (this.engine.isRunning) return;
    await this.store.resetMetadata();
    this.lastOutcome.set(null);
    await this.refreshState();
    await this.syncWatching();
  }

  /**
   * Deletes every SMS-imported transaction and the scan metadata, and turns
   * SMS import off. Manually entered transactions are not touched.
   */
  async deleteImportedData(): Promise<number> {
    if (this.engine.isRunning) throw new Error('An SMS scan is running');
    const deleted = await this.store.deleteImportedData();
    this.lastOutcome.set(null);
    await this.transactions.loadAll();
    await this.refreshState();
    await this.syncWatching();
    logSms('imported_data_deleted', { count: deleted });
    return deleted;
  }

  private async onResume(): Promise<void> {
    // Permission may have been revoked (or granted) in Android Settings meanwhile.
    await this.refreshPermission();
    await this.syncWatching();
    await this.scanOnAppOpen();
  }

  /** Watch the inbox only while enabled, permitted and in the foreground. */
  private async syncWatching(): Promise<void> {
    const shouldWatch = this.available && this.state().enabled && this.permission() === 'granted';

    if (!shouldWatch) {
      await this.pauseWatching();
      return;
    }
    if (this.stopWatching) return;

    try {
      this.stopWatching = await this.inbox.watch(() => void this.runScan(false, true));
    } catch (err) {
      this.stopWatching = null;
      logSms('watch_failed', { code: errorCode(err) });
      if (errorCode(err) === 'PERMISSION_DENIED') this.permission.set('denied');
    }
  }

  private async pauseWatching(): Promise<void> {
    const stop = this.stopWatching;
    this.stopWatching = null;
    if (stop) await stop().catch((err: unknown) => logSms('unwatch_failed', { code: errorCode(err) }));
  }

  /** `quiet`: triggered by a new message — keeps the last visible result unless something was imported. */
  private async runScan(auto: boolean, quiet = false): Promise<void> {
    if (this.scanning()) return;
    this.scanning.set(true);
    this.progress.set({ stage: 'connecting', checked: 0, candidates: 0 });

    try {
      const outcome = await this.engine.scan({ auto, onProgress: (p) => this.progress.set(p) });
      logSms('scan', {
        status: outcome.status,
        ...(outcome.status === 'success'
          ? { checked: outcome.summary.checked, imported: outcome.summary.imported, review: outcome.summary.awaitingReview }
          : {}),
      });
      if (outcome.status === 'skipped' && auto) return;

      const importedSomething = outcome.status === 'success' && (outcome.summary.imported > 0 || outcome.summary.awaitingReview > 0);
      if (!quiet || importedSomething || outcome.status !== 'success') this.lastOutcome.set(outcome);
      if (outcome.status === 'permission_denied') {
        await this.refreshPermission();
        await this.syncWatching();
      }
      if (outcome.status === 'success' && outcome.summary.imported > 0) await this.transactions.loadAll();
    } finally {
      this.scanning.set(false);
      this.progress.set(null);
      await this.refreshState();
    }
  }

  private async refreshState(): Promise<void> {
    this.state.set(await this.store.getState());
    await this.refreshReview();
    await this.refreshCount();
  }

  private async refreshReview(): Promise<void> {
    this.reviewItems.set(await this.store.reviewRecords());
  }

  private async refreshCount(): Promise<void> {
    this.importedCount.set(await this.store.countImportedTransactions());
  }
}

function errorCode(err: unknown): string {
  const code = (err as { code?: unknown } | null)?.code;
  return typeof code === 'string' ? code : err instanceof Error ? err.name : 'unknown';
}

/** Counts and codes only — never message content. */
function logSms(event: string, fields: Record<string, string | number>): void {
  console.info(`[lifeos-sms] ${event}`, fields);
}
