import { Component, inject, OnInit, signal } from '@angular/core';
import { RouterOutlet } from '@angular/router';
import { SettingsService } from './core/services/settings.service';
import { ThemeService } from './core/services/theme.service';
import { TransactionService } from './core/services/transaction.service';
import { TripService } from './core/services/trip.service';
import { BackButtonService } from './core/services/back-button.service';
import { SmsImportService } from './features/sms-import/services/sms-import.service';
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
  private backButton = inject(BackButtonService);
  private smsImport = inject(SmsImportService);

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
      await Promise.all([this.transactionService.loadAll(), this.tripService.loadAll()]);
    } finally {
      this.ready.set(true);
    }

    // SMS import (Android app only, if the user turned it on): checks new messages
    // in the background after the app is shown. Never blocks startup.
    void this.smsImport
      .init()
      .then(() => this.smsImport.scanOnAppOpen())
      .catch((err: unknown) => {
        // SMS import is optional: the rest of the app keeps working. No message content here.
        console.warn('[lifeos-sms] startup failed', err instanceof Error ? err.name : 'unknown');
      });
  }

  reload(): void {
    location.reload();
  }
}
