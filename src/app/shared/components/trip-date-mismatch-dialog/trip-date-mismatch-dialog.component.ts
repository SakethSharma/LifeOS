import { Component, OnDestroy, OnInit, computed, inject, input, output } from '@angular/core';
import { BackButtonService } from '../../../core/services/back-button.service';
import type { Trip } from '../../../core/models/trip.model';
import { tripMismatchCopy } from '../../../core/utilities/trip.util';

export interface TripMismatchItem {
  description: string;
  current: { date: string; time?: string };
  proposed: { date: string; time: string };
}

/**
 * Confirmation shown before a transaction dated outside a trip is assigned
 * to it. Cancel changes nothing; "Continue and Assign" lets the caller move
 * the transaction to the trip start and assign it. Render it only while open.
 */
@Component({
  selector: 'app-trip-date-mismatch-dialog',
  template: `
    <div class="dialog-overlay" (click)="cancelled.emit()">
      <div class="dialog mismatch" role="alertdialog" aria-modal="true" aria-labelledby="mismatch-title" aria-describedby="mismatch-body" (click)="$event.stopPropagation()">
        <div class="dialog-header">
          <h2 class="dialog-title" id="mismatch-title">{{ copy().title }}</h2>
        </div>
        <div class="dialog-body" id="mismatch-body">
          <p>The selected trip <strong>{{ trip().title }}</strong> is configured for:</p>
          <p class="range">{{ copy().range }}</p>
          @if (items().length === 1) {
            <p>{{ copy().lines[0] }}</p>
          } @else {
            <p>However, these transactions are currently dated:</p>
            <ul class="list">
              @for (line of copy().lines; track $index) {
                <li>{{ line }}</li>
              }
            </ul>
          }
          <p class="outcome">{{ copy().outcome }}</p>
          <p>Do you want to continue?</p>
        </div>
        <div class="dialog-actions">
          <button type="button" class="btn btn-secondary" (click)="cancelled.emit()" [disabled]="busy()">Cancel</button>
          <button type="button" class="btn" (click)="confirmed.emit()" [disabled]="busy()">{{ busy() ? 'Saving…' : 'Continue and Assign' }}</button>
        </div>
      </div>
    </div>
  `,
  styles: [
    `.mismatch { max-width: 460px; }
     .dialog-body p { margin: 0 0 0.625rem; line-height: 1.5; }
     .range { font-weight: 600; color: var(--text-primary); }
     .outcome { padding: 0.625rem 0.75rem; border-radius: var(--radius-sm); background: var(--warning-bg, rgba(245, 158, 11, 0.12)); color: var(--text-primary); }
     .list { margin: 0 0 0.75rem; padding-left: 1.125rem; max-height: 10rem; overflow: auto; font-size: 0.875rem; overflow-wrap: anywhere; }`,
  ],
})
export class TripDateMismatchDialogComponent implements OnInit, OnDestroy {
  private backButton = inject(BackButtonService);
  private unregisterBack: (() => void) | null = null;

  trip = input.required<Trip>();
  items = input.required<TripMismatchItem[]>();
  busy = input(false);

  confirmed = output<void>();
  cancelled = output<void>();

  copy = computed(() => tripMismatchCopy(this.trip(), this.items()));

  ngOnInit(): void {
    this.unregisterBack = this.backButton.register(() => this.cancelled.emit());
  }

  ngOnDestroy(): void {
    this.unregisterBack?.();
  }
}
