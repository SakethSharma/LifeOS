import { Component, OnDestroy, OnInit, computed, inject, input, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { TripOverlapError, TripService } from '../../../core/services/trip.service';
import { SettingsService } from '../../../core/services/settings.service';
import { BackButtonService } from '../../../core/services/back-button.service';
import type { DenominationCount } from '../../../core/models/transaction.model';
import type { NewTrip, Trip, TripLink, TripRoadmapItem } from '../../../core/models/trip.model';
import { generateId } from '../../../core/repositories/transaction.repository';
import { toDateString } from '../../../core/utilities/format.util';
import { denominationMismatch } from '../../../core/utilities/denomination.util';
import { roundMoney } from '../../../core/utilities/money.util';
import { formatTripDate, formatTripRange, itineraryDateBounds, itineraryOutOfRange } from '../../../core/utilities/trip.util';
import { DateFieldComponent } from '../../../shared/components/date-field/date-field.component';
import { TimeFieldComponent } from '../../../shared/components/time-field/time-field.component';
import { DenominationInputComponent } from '../../../shared/components/denomination-input/denomination-input.component';

/** Create / edit a trip. The parent renders it while open. */
@Component({
  selector: 'app-trip-form-dialog',
  imports: [FormsModule, DateFieldComponent, TimeFieldComponent, DenominationInputComponent],
  templateUrl: './trip-form-dialog.component.html',
  styleUrl: './trip-form-dialog.component.scss',
})
export class TripFormDialogComponent implements OnInit, OnDestroy {
  private tripService = inject(TripService);
  private settings = inject(SettingsService);
  private backButton = inject(BackButtonService);
  private unregisterBack: (() => void) | null = null;

  trip = input<Trip | null>(null);
  saved = output<Trip>();
  closed = output<void>();

  symbol = this.settings.currencySymbol;
  currencyCode = computed(() => this.settings.settings()?.currency ?? 'INR');
  isEdit = computed(() => !!this.trip());

  title = signal('');
  description = signal('');
  location = signal('');
  startDate = signal(toDateString(new Date()));
  startTime = signal('');
  endDate = signal('');
  endTime = signal('');
  initialCash = signal<number | null>(0);
  initialOnline = signal<number | null>(0);
  cashDenominations = signal<DenominationCount[]>([]);
  useDenominations = signal(false);
  members = signal<string[]>([]);
  memberInput = signal('');
  roadmap = signal<TripRoadmapItem[]>([]);
  links = signal<TripLink[]>([]);
  details = signal('');

  saving = signal(false);
  errors = signal<Record<string, string>>({});
  saveError = signal<string | null>(null);

  formatDate = formatTripDate;
  formatRange = formatTripRange;

  /**
   * Trips these dates overlap, set when a save is refused; non-null keeps the
   * conflict dialog open. The list shown is live (below), so it updates as
   * conflicting trips are adjusted — but only a new save decides.
   */
  conflicts = signal<Trip[] | null>(null);
  /** The conflicting trip being edited from the conflict dialog ("Adjust"). */
  adjusting = signal<Trip | null>(null);
  liveConflicts = computed(() =>
    this.conflicts()
      ? this.tripService.overlapsFor(
          { startDate: this.startDate(), startTime: this.startTime() || undefined, endDate: this.endDate() || undefined, endTime: this.endDate() ? this.endTime() || undefined : undefined },
          this.trip()?.id,
        )
      : [],
  );

  /** Dates itinerary stops may use; follows the start/end date as they change. */
  itineraryBounds = computed(() => itineraryDateBounds(this.startDate(), this.endDate()));

  /** Stops dated outside the current trip dates (kept, never deleted; saving waits until they're fixed). */
  outOfRangeStops = computed(() => itineraryOutOfRange(this.roadmap(), this.startDate(), this.endDate()));

  /** "Fort Aguada — 21-DEC-2026 MONDAY" for the warning list. */
  stopLabel(item: TripRoadmapItem): string {
    return `${item.title.trim() || 'Untitled stop'} — ${formatTripDate(item.date)}`;
  }

  /** Clears the date of an out-of-range stop so it can be re-picked (the stop itself is kept). */
  clearStopDate(id: string): void {
    this.updateRoadmap(id, { date: '' });
  }

  ngOnInit(): void {
    this.unregisterBack = this.backButton.register(() => this.close());
    const t = this.trip();
    if (!t) return;
    this.title.set(t.title);
    this.description.set(t.description ?? '');
    this.location.set(t.location ?? '');
    this.startDate.set(t.startDate);
    this.startTime.set(t.startTime ?? '');
    this.endDate.set(t.endDate ?? '');
    this.endTime.set(t.endTime ?? '');
    this.initialCash.set(t.initialCash);
    this.initialOnline.set(t.initialOnline);
    this.cashDenominations.set(t.initialCashDenominations ?? []);
    this.useDenominations.set(!!t.initialCashDenominations?.length);
    this.members.set([...t.members]);
    this.roadmap.set(t.roadmap.map((r) => ({ ...r })));
    this.links.set(t.links.map((l) => ({ ...l })));
    this.details.set(t.details ?? '');
  }

  ngOnDestroy(): void {
    this.unregisterBack?.();
  }

  close(): void {
    if (this.saving()) return;
    // Android Back / the overlay: step out of the conflict dialog first.
    if (this.conflicts()) {
      this.conflicts.set(null);
      return;
    }
    this.closed.emit();
  }

  /** "Change My Dates": back to this form to pick other dates. */
  dismissConflicts(): void {
    this.conflicts.set(null);
  }

  /** "Try Again" after adjusting: a full save, so every check (overlaps included) runs again. */
  retry(): void {
    void this.save();
  }

  // ---- Members ----------------------------------------------------------------------
  addMembers(): void {
    const names = this.memberInput().split(',').map((n) => n.trim()).filter(Boolean);
    if (names.length === 0) return;
    this.members.update((list) => [...list, ...names.filter((n) => !list.some((m) => m.toLowerCase() === n.toLowerCase()))]);
    this.memberInput.set('');
  }

  onMemberKey(event: KeyboardEvent): void {
    if (event.key === 'Enter' || event.key === ',') {
      event.preventDefault();
      this.addMembers();
    }
  }

  removeMember(name: string): void {
    this.members.update((list) => list.filter((m) => m !== name));
  }

  // ---- Roadmap & links -----------------------------------------------------------------
  addRoadmapItem(): void {
    this.roadmap.update((list) => [...list, { id: generateId(), title: '', date: '' }]);
  }

  updateRoadmap(id: string, patch: Partial<TripRoadmapItem>): void {
    this.roadmap.update((list) => list.map((r) => (r.id === id ? { ...r, ...patch } : r)));
  }

  removeRoadmap(id: string): void {
    this.roadmap.update((list) => list.filter((r) => r.id !== id));
  }

  addLink(): void {
    this.links.update((list) => [...list, { id: generateId(), label: '', url: '' }]);
  }

  updateLink(id: string, patch: Partial<TripLink>): void {
    this.links.update((list) => list.map((l) => (l.id === id ? { ...l, ...patch } : l)));
  }

  removeLink(id: string): void {
    this.links.update((list) => list.filter((l) => l.id !== id));
  }

  // ---- Save --------------------------------------------------------------------------
  validate(): boolean {
    const e: Record<string, string> = {};
    const cash = Number(this.initialCash() ?? 0);
    const online = Number(this.initialOnline() ?? 0);

    if (!this.title().trim()) e['title'] = 'Trip title is required';
    if (!this.startDate()) e['startDate'] = 'Start date is required';
    if (this.endDate() && this.endDate() < this.startDate()) e['endDate'] = 'End date must be on or after the start date';
    if (
      this.endDate() &&
      this.endDate() === this.startDate() &&
      this.startTime() &&
      this.endTime() &&
      this.endTime() < this.startTime()
    ) {
      e['endDate'] = 'End time must be after the start time';
    }
    if (!Number.isFinite(cash) || cash < 0) e['initialCash'] = 'Enter 0 or more';
    if (!Number.isFinite(online) || online < 0) e['initialOnline'] = 'Enter 0 or more';
    if (this.useDenominations()) {
      const mismatch = denominationMismatch(this.cashDenominations(), cash);
      if (mismatch) e['denominations'] = mismatch;
    }
    if (this.links().some((l) => l.url.trim() && !isWebUrl(l.url.trim()))) {
      e['links'] = 'Links must start with https:// or http://';
    }
    if (this.roadmap().some((r) => !r.title.trim() && (r.notes?.trim() || r.date))) {
      e['roadmap'] = 'Give each itinerary item a title (or remove it)';
    } else if (this.outOfRangeStops().length) {
      e['roadmap'] = 'Some itinerary stops are dated outside the trip dates. Change their dates, or change the trip start/end date, before saving.';
    }

    this.errors.set(e);
    return Object.keys(e).length === 0;
  }

  async save(): Promise<void> {
    this.addMembers();
    if (this.saving() || !this.validate()) return;

    const existing = this.trip();
    const data: NewTrip = {
      title: this.title().trim(),
      description: this.description().trim() || undefined,
      location: this.location().trim() || undefined,
      startDate: this.startDate(),
      startTime: this.startTime() || undefined,
      endDate: this.endDate() || undefined,
      endTime: this.endDate() ? this.endTime() || undefined : undefined,
      status: existing?.status ?? 'active',
      initialCash: roundMoney(Number(this.initialCash() ?? 0)),
      initialOnline: roundMoney(Number(this.initialOnline() ?? 0)),
      initialCashDenominations: this.useDenominations() ? this.cashDenominations() : undefined,
      finalCashActual: existing?.finalCashActual,
      finalOnlineActual: existing?.finalOnlineActual,
      members: this.members(),
      roadmap: this.roadmap()
        .filter((r) => r.title.trim())
        .map((r) => ({ id: r.id, title: r.title.trim(), ...(r.date ? { date: r.date } : {}), ...(r.notes?.trim() ? { notes: r.notes.trim() } : {}) }))
        .sort((a, b) => (a.date ?? '9999').localeCompare(b.date ?? '9999')),
      memories: existing?.memories ?? [],
      links: this.links()
        .filter((l) => l.url.trim())
        .map((l) => ({ id: l.id, url: l.url.trim(), label: l.label.trim() || hostOf(l.url.trim()) })),
      details: this.details().trim() || undefined,
    };

    // No two trips may overlap: show every conflict and let the user adjust them.
    const conflicts = this.tripService.overlapsFor(data, existing?.id);
    if (conflicts.length) {
      this.conflicts.set(conflicts);
      return;
    }

    this.saving.set(true);
    this.saveError.set(null);
    try {
      const result = existing ? await this.tripService.update(existing.id, data) : await this.tripService.create(data);
      this.saving.set(false);
      this.conflicts.set(null);
      this.saved.emit(result);
    } catch (err) {
      if (err instanceof TripOverlapError) {
        this.saving.set(false);
        this.conflicts.set(err.conflicts);
        return;
      }
      console.error('Saving the trip failed', err);
      this.saveError.set('The trip could not be saved. Please try again.');
      this.saving.set(false);
    }
  }
}

export function isWebUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:';
  } catch {
    return false;
  }
}

function hostOf(value: string): string {
  try {
    return new URL(value).hostname.replace(/^www\./, '');
  } catch {
    return 'Link';
  }
}
