import { Injectable, inject } from '@angular/core';
import { db } from '../repositories/database';
import { AiService } from './ai.service';
import { SettingsService } from './settings.service';
import { TransactionService } from './transaction.service';
import { TripService } from './trip.service';
import type { AiCacheEntry, Trip, TripAiSummary } from '../models/trip.model';
import { AiRequestError } from '../ai/ai-errors';
import {
  type MonthlyAnalysis,
  type MonthlyFacts,
  AiOutputError,
  asDataBlock,
  buildMonthlyFacts,
  buildTripSummaryInput,
  localMonthlyAnalysis,
  monthlyFactsFingerprint,
  parseMonthlyAnalysis,
  parseTripSummary,
} from '../ai/insight-payloads';
import { tripDataFingerprint } from '../utilities/trip.util';

export interface MonthlyInsight {
  facts: MonthlyFacts;
  /** Always available: computed on the device from the user's records. */
  local: MonthlyAnalysis;
}

export interface CachedAiAnalysis {
  analysis: MonthlyAnalysis;
  generatedAt: string;
  provider: string;
  /** False when the month's data changed after this analysis was generated. */
  current: boolean;
}

/**
 * Monthly spending analysis and AI trip summaries.
 *
 * Usage controls: AI is only called when the user asks for it; a result for
 * unchanged data is reused from the cache instead of calling again; a request
 * already in flight is shared rather than repeated. Answers that aren't the
 * requested JSON are rejected (EMPTY_RESPONSE) rather than shown.
 */
@Injectable({ providedIn: 'root' })
export class InsightsService {
  private readonly ai = inject(AiService);
  private readonly settings = inject(SettingsService);
  private readonly transactions = inject(TransactionService);
  private readonly trips = inject(TripService);

  private readonly inFlight = new Map<string, Promise<unknown>>();

  private currency(): { code: string; symbol: string } {
    const s = this.settings.current;
    return { code: s?.currency ?? 'INR', symbol: this.settings.currencySymbol() };
  }

  monthly(monthKey: string, today: Date = new Date()): MonthlyInsight {
    const facts = buildMonthlyFacts(this.transactions.transactions(), monthKey, this.currency(), today);
    return { facts, local: localMonthlyAnalysis(facts) };
  }

  /** The stored AI analysis for a month, if one was generated before. */
  async cachedMonthly(facts: MonthlyFacts): Promise<CachedAiAnalysis | null> {
    const entry = await db.aiCache.get(monthlyCacheId(facts.monthKey));
    if (!entry || entry.kind !== 'monthly_analysis') return null;
    const analysis = entry.payload as MonthlyAnalysis;
    if (!analysis || !Array.isArray(analysis.observations)) return null;
    return {
      analysis,
      generatedAt: entry.generatedAt,
      provider: entry.provider,
      current: entry.fingerprint === monthlyFactsFingerprint(facts),
    };
  }

  /** Asks the connected AI to analyse the month (reusing a current cached answer). */
  async generateMonthly(facts: MonthlyFacts, force = false): Promise<CachedAiAnalysis> {
    const fp = monthlyFactsFingerprint(facts);

    if (!force) {
      const cached = await this.cachedMonthly(facts);
      if (cached?.current) return cached;
    }

    const key = `monthly:${facts.monthKey}:${fp}`;
    return this.once(key, async () => {
      const reply = await this.ai.extract('monthly_analysis', [asDataBlock(facts)]);
      const analysis = parseOrFail(() => parseMonthlyAnalysis(reply));
      const entry: AiCacheEntry = {
        id: monthlyCacheId(facts.monthKey),
        kind: 'monthly_analysis',
        fingerprint: fp,
        payload: analysis,
        provider: this.ai.activeProvider() ?? 'unknown',
        generatedAt: new Date().toISOString(),
      };
      await db.aiCache.put(entry);
      return { analysis, generatedAt: entry.generatedAt, provider: entry.provider, current: true };
    });
  }

  /** Fingerprint of the trip's current data, to tell whether a saved summary is out of date. */
  tripFingerprint(trip: Trip): string {
    return tripDataFingerprint(trip, this.transactions.transactions(), this.trips.ledger());
  }

  /** Generates (or regenerates) the AI summary of a trip and saves it with the trip. */
  async generateTripSummary(trip: Trip): Promise<TripAiSummary> {
    const fp = this.tripFingerprint(trip);
    return this.once(`trip:${trip.id}:${fp}`, async () => {
      const input = buildTripSummaryInput(trip, this.trips.financials(trip), this.transactions.transactions(), this.currency());
      const reply = await this.ai.extract('trip_summary', [asDataBlock(input)]);
      const parsed = parseOrFail(() => parseTripSummary(reply));
      const summary: TripAiSummary = {
        ...parsed,
        generatedAt: new Date().toISOString(),
        provider: this.ai.activeProvider() ?? 'unknown',
        dataFingerprint: fp,
      };
      await this.trips.saveSummary(trip.id, summary);
      return summary;
    });
  }

  private once<T>(key: string, run: () => Promise<T>): Promise<T> {
    const existing = this.inFlight.get(key);
    if (existing) return existing as Promise<T>;
    const promise = run().finally(() => this.inFlight.delete(key));
    this.inFlight.set(key, promise);
    return promise;
  }
}

export function monthlyCacheId(monthKey: string): string {
  return `monthly:${monthKey}`;
}

/** An answer that isn't the JSON asked for is treated as no usable answer. */
function parseOrFail<T>(parse: () => T): T {
  try {
    return parse();
  } catch (err) {
    if (err instanceof AiOutputError) {
      console.warn('AI analysis: unusable answer —', err.message);
      throw new AiRequestError('EMPTY_RESPONSE');
    }
    throw err;
  }
}
