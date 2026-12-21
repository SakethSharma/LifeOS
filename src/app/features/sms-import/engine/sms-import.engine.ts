/**
 * Orchestrates an SMS import: permission → plan the window → read the inbox
 * page by page → classify locally → deduplicate → commit everything in one
 * atomic write → advance the checkpoint. Framework-free; the Angular service
 * supplies the native inbox and the Dexie store.
 *
 * Guarantees:
 *  - one scan at a time (a second call joins the running one);
 *  - nothing is written, and the checkpoint doesn't move, unless the whole
 *    scan succeeds (transactions, message records and checkpoint are one write);
 *  - raw message text never leaves this function — only extracted fields are
 *    kept, and only for items awaiting review.
 */
import type { Transaction } from '../../../core/models/transaction.model';
import { NOTES_NEEDED } from '../../../core/models/transaction.model';
import type { Trip } from '../../../core/models/trip.model';
import { transactionSortKey } from '../../../core/repositories/transaction-migration';
import { resolveAutoTrip } from '../../../core/utilities/trip.util';
import type {
  RawSms,
  SmsImportState,
  SmsMessageRecord,
  SmsReviewReason,
  SmsScanSummary,
  SmsTransactionCandidate,
} from '../models/sms-import.model';
import { SMS_METADATA_RETENTION_DAYS } from '../models/sms-import.model';
import { classifySms } from '../utils/sms-parser.util';
import {
  CONTENT_DUPLICATE_WINDOW_MS,
  contentKey,
  findLikelyExisting,
  importKey,
  messageKey,
  transactionTypeFor,
} from '../utils/sms-dedup.util';
import { planSmsScan, shouldAutoScan } from '../utils/sms-scan-plan.util';
import type { SmsScanWindow } from '../utils/sms-scan-plan.util';

export type SmsPermission = 'granted' | 'denied' | 'prompt';

/** Native inbox access (Android). Implemented by the Capacitor plugin bridge. */
export interface SmsInbox {
  isAvailable(): boolean;
  checkPermission(): Promise<SmsPermission>;
  requestPermission(): Promise<SmsPermission>;
  /** Inbox messages received in [from, to], OLDEST first, paged. */
  query(options: { from: number; to: number; offset: number; limit: number }): Promise<RawSms[]>;
}

/** Local persistence. `commit` must be atomic. */
export interface SmsImportStore {
  getState(): Promise<SmsImportState>;
  saveState(state: SmsImportState): Promise<void>;
  getMessageRecords(keys: string[]): Promise<Map<string, SmsMessageRecord>>;
  /** Import keys from `keys` that already exist on transactions. */
  existingImportKeys(keys: string[]): Promise<Set<string>>;
  /** Transactions dated within [fromDate, toDate] ("YYYY-MM-DD"). */
  transactionsBetween(fromDate: string, toDate: string): Promise<Transaction[]>;
  commit(batch: { transactions: Transaction[]; records: SmsMessageRecord[]; state?: SmsImportState }): Promise<void>;
  pruneRecords(olderThan: number): Promise<number>;
  reviewRecords(): Promise<SmsMessageRecord[]>;
  /** Message records received within [from, to] (epoch ms), for repeated-notification checks. */
  recordsBetween(from: number, to: number): Promise<SmsMessageRecord[]>;
  /** Active trips, for the same automatic trip tagging manual entries get. */
  activeTrips(): Promise<Trip[]>;
}

/** Error code the native plugin uses when the permission is missing or was revoked. */
export const SMS_PERMISSION_ERROR = 'PERMISSION_DENIED';

export type SmsScanStage = 'connecting' | 'reading' | 'filtering' | 'deduplicating' | 'saving' | 'done';

export interface SmsScanProgress {
  stage: SmsScanStage;
  checked: number;
  candidates: number;
}

export type SmsScanOutcome =
  | { status: 'success'; summary: SmsScanSummary; window: SmsScanWindow }
  | { status: 'skipped'; reason: 'disabled' | 'not_onboarded' | 'too_soon' }
  | { status: 'permission_denied' }
  | { status: 'unavailable' }
  | { status: 'cancelled' }
  | { status: 'failed' };

const PAGE_SIZE = 300;
/** Hard cap per scan so a huge inbox can't freeze the app; the checkpoint makes the next scan continue. */
const MAX_MESSAGES_PER_SCAN = 6000;

export class SmsImportEngine {
  private running: Promise<SmsScanOutcome> | null = null;

  constructor(
    private readonly inbox: SmsInbox,
    private readonly store: SmsImportStore,
    private readonly now: () => number = () => Date.now(),
    private readonly newId: () => string = defaultId,
  ) {}

  get isRunning(): boolean {
    return this.running !== null;
  }

  /**
   * Runs a scan, or joins the one already running. `auto` = app-open scan,
   * which is skipped when disabled, not set up yet, or run very recently.
   */
  scan(options: { auto?: boolean; signal?: AbortSignal; onProgress?: (p: SmsScanProgress) => void } = {}): Promise<SmsScanOutcome> {
    if (this.running) return this.running;

    this.running = this.run(options).finally(() => {
      this.running = null;
    });
    return this.running;
  }

  /** Imports a reviewed candidate (possibly edited by the user). */
  async confirmReview(key: string, edited: SmsTransactionCandidate): Promise<Transaction | null> {
    const record = (await this.store.getMessageRecords([key])).get(key);
    if (!record || record.status !== 'review' || !isValidCandidate(edited)) return null;

    const keyForImport = `sms:review:${key}`;
    const trip = resolveAutoTrip(await this.store.activeTrips(), edited.date, edited.time);
    const transaction = this.toTransaction(edited, keyForImport, trip.kind === 'single' ? trip.trip.id : undefined);
    await this.store.commit({
      transactions: [transaction],
      records: [{ messageKey: key, status: 'imported', smsDate: record.smsDate, updatedAt: this.now() }],
    });
    return transaction;
  }

  /** A false positive: never shown again. Only the hash and date are kept. */
  async rejectReview(key: string): Promise<void> {
    const record = (await this.store.getMessageRecords([key])).get(key);
    if (!record || record.status !== 'review') return;
    await this.store.commit({
      transactions: [],
      records: [{ messageKey: key, status: 'rejected', smsDate: record.smsDate, updatedAt: this.now() }],
    });
  }

  private async run(options: { auto?: boolean; signal?: AbortSignal; onProgress?: (p: SmsScanProgress) => void }): Promise<SmsScanOutcome> {
    const progress = (stage: SmsScanStage, checked = 0, candidates = 0) => options.onProgress?.({ stage, checked, candidates });
    const startedAt = this.now();
    const state = await this.store.getState();

    if (!state.enabled) return { status: 'skipped', reason: 'disabled' };
    if (!state.onboarded) return { status: 'skipped', reason: 'not_onboarded' };
    if (options.auto && !shouldAutoScan(state, startedAt)) return { status: 'skipped', reason: 'too_soon' };

    if (!this.inbox.isAvailable()) {
      await this.store.saveState({ ...state, lastScanAttemptAt: startedAt, lastScanStatus: 'unavailable' });
      return { status: 'unavailable' };
    }

    progress('connecting');
    if ((await this.inbox.checkPermission()) !== 'granted') {
      await this.store.saveState({ ...state, lastScanAttemptAt: startedAt, lastScanStatus: 'permission_denied' });
      return { status: 'permission_denied' };
    }

    const window = planSmsScan(state, startedAt);

    try {
      // 1. Read the window, page by page.
      const messages: RawSms[] = [];
      let truncatedAt: number | null = null;
      for (let offset = 0; ; offset += PAGE_SIZE) {
        if (options.signal?.aborted) return { status: 'cancelled' };
        const page = await this.inbox.query({ from: window.from, to: window.to, offset, limit: PAGE_SIZE });
        messages.push(...page.filter(isUsableMessage));
        progress('reading', messages.length);
        if (page.length < PAGE_SIZE) break;
        if (offset + PAGE_SIZE >= MAX_MESSAGES_PER_SCAN) {
          // Oldest first: everything up to the last message read is complete; the next scan continues from there.
          const lastDate = page[page.length - 1]?.date;
          truncatedAt = Number.isFinite(lastDate) ? lastDate : null;
          break;
        }
      }
      const checkpoint = truncatedAt !== null && truncatedAt < window.to ? truncatedAt : window.to;

      // 2. Classify locally; skip messages already handled.
      progress('filtering', messages.length);
      const keys = messages.map(messageKey);
      const contents = messages.map(contentKey);
      const known = await this.store.getMessageRecords([...new Set(keys)]);
      // Earlier copies of the same notification (identical sender + text) received shortly before.
      const earliest = Math.min(...messages.map((m) => m.date).filter(Number.isFinite));
      const recent = Number.isFinite(earliest)
        ? await this.store.recordsBetween(earliest - CONTENT_DUPLICATE_WINDOW_MS, window.to)
        : [];
      const seenContent = new Map<string, number>();
      for (const r of recent) if (r.contentKey) seenContent.set(r.contentKey, Math.max(seenContent.get(r.contentKey) ?? -Infinity, r.smsDate));
      const summary: SmsScanSummary = { checked: messages.length, candidates: 0, imported: 0, ignored: 0, duplicates: 0, awaitingReview: 0 };
      const found: { key: string; content: string; sms: RawSms; candidate: SmsTransactionCandidate; reviewReason?: SmsReviewReason }[] = [];
      const repeats: SmsMessageRecord[] = [];
      const seenInBatch = new Set<string>();

      messages.forEach((sms, i) => {
        const key = keys[i];
        if (known.has(key) || seenInBatch.has(key)) {
          summary.duplicates++;
          return;
        }
        seenInBatch.add(key);

        const result = classifySms(sms);
        if (result.status === 'ignored') {
          summary.ignored++;
          return;
        }
        // The bank re-sent the identical notification: same transaction, not a new one.
        // Only when the text itself pins the transaction down (a reference, or a
        // stated date): identical undated texts can be two genuine payments, and
        // those go to the "possible duplicate" review below instead.
        const content = contents[i];
        const previous = seenContent.get(content);
        const pinned = !!result.candidate.reference || result.candidate.timeSource === 'message';
        if (pinned && previous !== undefined && Math.abs(sms.date - previous) <= CONTENT_DUPLICATE_WINDOW_MS) {
          summary.duplicates++;
          repeats.push({ messageKey: key, status: 'imported', smsDate: sms.date, contentKey: content, updatedAt: this.now() });
          return;
        }
        seenContent.set(content, sms.date);

        found.push({ key, content, sms, candidate: result.candidate, ...(result.status === 'review' ? { reviewReason: result.reason } : {}) });
      });
      summary.candidates = found.length;

      if (options.signal?.aborted) return { status: 'cancelled' };

      // 3. Deduplicate against saved transactions and within this batch.
      progress('deduplicating', messages.length, found.length);
      const importKeys = found.map((f) => importKey(f.candidate, f.sms));
      const existingKeys = await this.store.existingImportKeys([...new Set(importKeys)]);
      const dates = found.map((f) => f.candidate.date).sort();
      const nearby = dates.length ? await this.store.transactionsBetween(shiftDay(dates[0], -1), shiftDay(dates[dates.length - 1], 1)) : [];

      const transactions: Transaction[] = [];
      const records: SmsMessageRecord[] = [...repeats];
      const trips = found.length ? await this.store.activeTrips() : [];
      let tripAmbiguous = 0;
      const acceptedKeys = new Set<string>();
      const recordedAt = this.now();

      found.forEach((f, i) => {
        const keyForImport = importKeys[i];
        const smsDate = f.sms.date;

        if (existingKeys.has(keyForImport) || acceptedKeys.has(keyForImport)) {
          summary.duplicates++;
          records.push({ messageKey: f.key, status: 'imported', smsDate, contentKey: f.content, updatedAt: recordedAt });
          return;
        }

        // Same type and amount within a day (a manual entry, or another SMS about the same payment): ask.
        const reviewReason = f.reviewReason ?? (findLikelyExisting(f.candidate, [...nearby, ...transactions]) ? 'possible_manual_duplicate' : undefined);
        if (reviewReason) {
          summary.awaitingReview++;
          records.push({ messageKey: f.key, status: 'review', smsDate, candidate: f.candidate, reviewReason, contentKey: f.content, updatedAt: recordedAt });
          return;
        }

        acceptedKeys.add(keyForImport);
        // Same automatic trip tagging as a manual entry; overlapping trips are left for the user.
        const trip = resolveAutoTrip(trips, f.candidate.date, f.candidate.time);
        if (trip.kind === 'ambiguous') tripAmbiguous++;
        transactions.push(this.toTransaction(f.candidate, keyForImport, trip.kind === 'single' ? trip.trip.id : undefined));
        records.push({ messageKey: f.key, status: 'imported', smsDate, contentKey: f.content, updatedAt: recordedAt });
        summary.imported++;
      });

      if (tripAmbiguous) summary.tripAmbiguous = tripAmbiguous;
      if (options.signal?.aborted) return { status: 'cancelled' };

      // 4. One atomic write: transactions + message records + checkpoint.
      progress('saving', messages.length, found.length);
      const fresh = await this.store.getState();
      await this.store.commit({
        transactions,
        records,
        state: {
          ...fresh,
          coveredFrom: fresh.coveredFrom === null ? window.from : Math.min(fresh.coveredFrom, window.from),
          lastSuccessfulSmsScanAt: checkpoint,
          lastScanAttemptAt: startedAt,
          lastScanStatus: 'success',
          lastScanSummary: summary,
          totals: {
            imported: (fresh.totals?.imported ?? 0) + summary.imported,
            ignored: (fresh.totals?.ignored ?? 0) + summary.ignored,
            duplicates: (fresh.totals?.duplicates ?? 0) + summary.duplicates,
          },
        },
      });

      await this.store.pruneRecords(this.now() - SMS_METADATA_RETENTION_DAYS * 86_400_000).catch(() => 0);
      progress('done', messages.length, found.length);
      return { status: 'success', summary, window };
    } catch (err) {
      // Nothing was committed; the checkpoint stays where it was, so the next scan resumes safely.
      // Permission revoked mid-scan (Android Settings) is reported as such, not as a failure.
      const revoked = errorCode(err) === SMS_PERMISSION_ERROR;
      const fresh = await this.store.getState().catch(() => state);
      await this.store
        .saveState({ ...fresh, lastScanAttemptAt: startedAt, lastScanStatus: revoked ? 'permission_denied' : 'failed' })
        .catch(() => undefined);
      return revoked ? { status: 'permission_denied' } : { status: 'failed' };
    }
  }

  private toTransaction(candidate: SmsTransactionCandidate, keyForImport: string, tripId?: string): Transaction {
    const nowIso = new Date(this.now()).toISOString();
    const details = {
      ...(candidate.mode ? { mode: candidate.mode } : candidate.paymentMethod ? { mode: candidate.paymentMethod } : {}),
      ...(candidate.bank ? { bank: candidate.bank } : {}),
      ...(candidate.accountSuffix ? { accountSuffix: candidate.accountSuffix } : {}),
      ...(candidate.reference ? { reference: candidate.reference } : {}),
      ...(candidate.counterparty
        ? { counterparty: candidate.counterparty, counterpartyRole: candidate.kind === 'debit' ? ('recipient' as const) : ('sender' as const) }
        : {}),
      ...(candidate.receivedAt ? { receivedAt: candidate.receivedAt } : {}),
      ...(candidate.timeSource ? { timeSource: candidate.timeSource } : {}),
    };

    const transaction: Transaction = {
      id: this.newId(),
      type: transactionTypeFor(candidate),
      amount: candidate.amount,
      category: categoryFor(candidate),
      date: candidate.date,
      ...(candidate.time ? { time: candidate.time } : {}),
      description: describeSmsTransaction(candidate),
      ...(candidate.paymentMethod ? { paymentMethod: candidate.paymentMethod } : {}),
      notes: NOTES_NEEDED,
      ...(candidate.counterparty ? { merchant: candidate.counterparty } : {}),
      ...(tripId ? { tripId } : {}),
      source: 'sms',
      importKey: keyForImport,
      importDetails: details,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    // Same ordering key the repository maintains, so imports appear in the paginated list.
    transaction.sortKey = transactionSortKey(transaction);
    return transaction;
  }
}

/** Only well-known merchants get a category; everything else is "Others" rather than a guess. */
const MERCHANT_CATEGORIES: { pattern: RegExp; category: string }[] = [
  { pattern: /swiggy|zomato|domino|mcdonald|kfc|starbucks|blinkit|zepto|bigbasket|instamart/i, category: 'Food' },
  { pattern: /\buber\b|\bola\b|rapido|irctc|redbus|metro|fastag|petrol|fuel|indian ?oil|hpcl|bpcl/i, category: 'Transportation' },
  { pattern: /reliance ?digital|croma/i, category: 'Shopping (Electronics)' },
  { pattern: /myntra|ajio/i, category: 'Shopping (Clothes)' },
  { pattern: /amazon|flipkart|meesho|nykaa|tata ?cliq/i, category: 'Shopping (Others)' },
  { pattern: /electricity|bescom|tneb/i, category: 'Electricity Bills' },
  { pattern: /airtel|\bjio\b|vodafone|\bvi\b|bsnl|recharge/i, category: 'Mobile Recharge' },
  { pattern: /hospital|clinic/i, category: 'Hospital Bills' },
  { pattern: /apollo|pharmeasy|1mg|netmeds|pharmacy/i, category: 'Health Care' },
];

function categoryFor(candidate: SmsTransactionCandidate): string {
  if (candidate.kind === 'refund') return 'Refund';
  // Income keeps the income list's "Other"; expenses use the expense list's "Others".
  if (candidate.kind === 'credit') return 'Other';
  if (candidate.isAtmWithdrawal) return 'Others';
  const name = candidate.counterparty ?? '';
  return MERCHANT_CATEGORIES.find((m) => m.pattern.test(name))?.category ?? 'Others';
}

const RAILS = new Set(['IMPS', 'NEFT', 'RTGS']);

/**
 * "UPI payment of ₹450 to Swiggy", "IMPS transfer of ₹5,000 to Rahul",
 * "Debit card payment of ₹1,250 at Amazon", "NEFT credit of ₹85,000 from ACME".
 * Bank SMS amounts are rupees, so the rupee sign is used whatever the app currency.
 * Only stated facts: no payee is named when the message doesn't name one.
 */
export function describeSmsTransaction(candidate: SmsTransactionCandidate): string {
  const amount = `₹${candidate.amount.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
  const who = candidate.counterparty;
  const mode = candidate.mode ?? (candidate.paymentMethod === 'Bank Transfer' ? undefined : candidate.paymentMethod);

  if (candidate.kind === 'refund') return who ? `Refund of ${amount} from ${who}` : `Refund of ${amount}`;

  if (candidate.kind === 'credit') {
    const label = mode && mode !== 'ATM' ? `${mode} credit` : 'Credit';
    return who ? `${label} of ${amount} from ${who}` : `${label} of ${amount}`;
  }

  if (candidate.isAtmWithdrawal || mode === 'ATM') return `ATM withdrawal of ${amount}`;
  if (mode === 'Debit Card' || mode === 'Credit Card') {
    const label = mode === 'Debit Card' ? 'Debit card' : 'Credit card';
    return who ? `${label} payment of ${amount} at ${who}` : `${label} payment of ${amount}`;
  }
  if (mode && RAILS.has(mode)) return who ? `${mode} transfer of ${amount} to ${who}` : `${mode} transfer of ${amount}`;
  const label = mode === 'UPI' ? 'UPI payment' : mode === 'Net Banking' ? 'Net banking payment' : 'Payment';
  return who ? `${label} of ${amount} to ${who}` : `${label} of ${amount}`;
}

export function isValidCandidate(c: SmsTransactionCandidate): boolean {
  return (
    (c.kind === 'debit' || c.kind === 'credit' || c.kind === 'refund') &&
    Number.isFinite(c.amount) &&
    c.amount > 0 &&
    c.amount < 1_000_000_000 &&
    /^\d{4}-\d{2}-\d{2}$/.test(c.date) &&
    !Number.isNaN(Date.parse(`${c.date}T00:00:00`))
  );
}

function isUsableMessage(sms: RawSms): boolean {
  return !!sms && typeof sms.body === 'string' && sms.body.length > 0 && sms.body.length < 2000;
}

function errorCode(err: unknown): string | undefined {
  const code = (err as { code?: unknown } | null)?.code;
  return typeof code === 'string' ? code : undefined;
}

function shiftDay(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00`);
  d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function defaultId(): string {
  return typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `id-${Date.now()}-${Math.random().toString(36).slice(2, 11)}`;
}
