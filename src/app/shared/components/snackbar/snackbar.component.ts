import { Component, OnDestroy, OnInit, input, output } from "@angular/core";

/** How long a snackbar stays up by default. */
export const SNACKBAR_DURATION_MS = 3000;

/**
 * A short message at the bottom of the screen, above the mobile bottom bar.
 * A thin bar along its bottom edge runs out over `duration`; when it
 * finishes the snackbar dismisses itself. The ✕ dismisses it at once.
 * Show a new message by creating a new instance (e.g. `@for … track id`).
 */
@Component({
  selector: "app-snackbar",
  standalone: true,
  template: `
    <div class="snackbar" role="status" aria-live="polite">
      <span class="snackbar-text">{{ message() }}</span>
      <button type="button" class="snackbar-close" aria-label="Dismiss" (click)="dismiss()">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" aria-hidden="true">
          <line x1="18" y1="6" x2="6" y2="18" /><line x1="6" y1="6" x2="18" y2="18" />
        </svg>
      </button>
      <span class="snackbar-timer" aria-hidden="true" [style.animation-duration.ms]="duration()" (animationend)="dismiss()"></span>
    </div>
  `,
  styleUrl: "./snackbar.component.scss",
})
export class SnackbarComponent implements OnInit, OnDestroy {
  message = input.required<string>();
  duration = input<number>(SNACKBAR_DURATION_MS);

  dismissed = output<void>();

  private done = false;
  /** Backup in case animations don't run (hidden tab, disabled animations). */
  private fallback: ReturnType<typeof setTimeout> | null = null;

  ngOnInit(): void {
    this.fallback = setTimeout(() => this.dismiss(), this.duration() + 250);
  }

  ngOnDestroy(): void {
    if (this.fallback) clearTimeout(this.fallback);
  }

  dismiss(): void {
    if (this.done) return;
    this.done = true;
    if (this.fallback) clearTimeout(this.fallback);
    this.dismissed.emit();
  }
}
