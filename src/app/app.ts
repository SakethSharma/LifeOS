import { Component, inject, OnInit, signal } from '@angular/core';
import { RouterOutlet } from '@angular/router';
import { SettingsService } from './core/services/settings.service';
import { ThemeService } from './core/services/theme.service';
import { TransactionService } from './core/services/transaction.service';
import { TripService } from './core/services/trip.service';
import { CreditCardService } from './core/services/credit-card.service';
import { BackButtonService } from './core/services/back-button.service';
import { openDatabase } from './core/repositories/database';

@Component({
  selector: 'app-root',
  // Render routes only after settings and transactions are loaded, so a refresh
  // does not flash the empty state or read unloaded settings.
  template: `@if (dbError(); as message) {
      <div class="db-error" role="alert">
        <h1>LifeOS couldn't open your data</h1>
        <p>{{ message }}</p>
        <button type="button" class="btn" (click)="reload()">Reload</button>
      </div>
    } @else if (ready()) {
      <router-outlet></router-outlet>
    }`,
  styles: [
    `.db-error { max-width: 480px; margin: 15vh auto; padding: 1.5rem; text-align: center; display: grid; gap: 1rem; }
     .db-error p { color: var(--text-secondary); }`,
  ],
  imports: [RouterOutlet],
})
export class App implements OnInit {
  private settings = inject(SettingsService);
  private themeService = inject(ThemeService);
  private transactionService = inject(TransactionService);
  private tripService = inject(TripService);
  private creditCardService = inject(CreditCardService);
  private backButton = inject(BackButtonService);

  ready = signal(false);
  dbError = signal<string | null>(null);

  async ngOnInit(): Promise<void> {
    void this.backButton.init();

    // Runs any pending database upgrade first; a failed upgrade leaves the old
    // data untouched and is reported instead of showing an empty app.
    const opened = await openDatabase();

    if (!opened.ok) {
      this.dbError.set(opened.message);
      return;
    }

    try {
      await this.settings.load();
      await Promise.all([this.transactionService.loadAll(), this.tripService.loadAll(), this.creditCardService.loadAll()]);
    } finally {
      this.ready.set(true);
    }

    // SMS import is postponed (Play Protect / Google Play SMS restrictions):
    // nothing reads SMS in this release. See docs/sms-import-postponed.md.
  }

  reload(): void {
    location.reload();
  }
}
