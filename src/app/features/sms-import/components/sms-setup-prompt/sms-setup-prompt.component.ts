import { Component, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { SmsImportService } from '../../services/sms-import.service';
import type { SmsHistoryMonths } from '../../models/sms-import.model';
import { SmsDisclosureComponent } from '../sms-disclosure/sms-disclosure.component';

/**
 * One-time SMS import offer on Home, in the normal flow of the app (Google
 * Play requires the disclosure not to be reachable only from a settings
 * menu). Shown only in the SMS-enabled Android build, until the user agrees
 * or taps "Not now". Settings keeps the same option afterwards.
 */
@Component({
  selector: 'app-sms-setup-prompt',
  standalone: true,
  imports: [SmsDisclosureComponent, RouterLink],
  template: `
    @if (sms.showSetupPrompt()) {
      <section class="card sms-setup-prompt">
        <app-sms-disclosure [allowDecline]="true" [busy]="busy()" (agreed)="agree($event)" (declined)="decline()" />
      </section>
    } @else if (result()) {
      <section class="card sms-setup-prompt" role="status">
        <p>{{ result() }}</p>
        <a routerLink="/settings" fragment="sms-import">SMS import settings</a>
      </section>
    }
  `,
  styles: `
    .sms-setup-prompt {
      padding: 16px;
      margin-bottom: 16px;
    }
    p {
      margin: 0 0 8px;
    }
  `,
})
export class SmsSetupPromptComponent {
  protected sms = inject(SmsImportService);
  busy = signal(false);
  result = signal<string | null>(null);

  async agree(months: SmsHistoryMonths): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    try {
      await this.sms.acceptDisclosure();
      const permission = await this.sms.enable(months);
      this.result.set(
        permission === 'granted'
          ? 'SMS import is on. Imported transactions appear in Transactions and on your dashboard.'
          : 'SMS access was not allowed, so nothing was imported. You can allow it later in Settings.',
      );
    } catch (err) {
      this.result.set("SMS import couldn't be set up. Nothing was imported — try again from Settings.");
      console.warn('[lifeos-sms] setup failed', err instanceof Error ? err.name : 'unknown');
    } finally {
      this.busy.set(false);
    }
  }

  async decline(): Promise<void> {
    await this.sms.dismissSetupPrompt();
  }
}
