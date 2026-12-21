import { Component, input, output, signal } from '@angular/core';
import { SMS_HISTORY_OPTIONS } from '../../models/sms-import.model';
import type { SmsHistoryMonths } from '../../models/sms-import.model';

/**
 * The prominent in-app disclosure for SMS access (Google Play User Data
 * policy): what is accessed, what is kept, that nothing is shared, and how to
 * turn it off — followed by an affirmative "Agree" tap. Android's permission
 * dialog is shown only after that tap. Closing or leaving this is never
 * treated as consent.
 */
@Component({
  selector: 'app-sms-disclosure',
  standalone: true,
  templateUrl: './sms-disclosure.component.html',
  styleUrl: './sms-disclosure.component.scss',
})
export class SmsDisclosureComponent {
  readonly options = SMS_HISTORY_OPTIONS;

  /** Shows "Not now" (the Home prompt). Settings has no decline button: leaving is enough. */
  allowDecline = input(false);
  busy = input(false);

  agreed = output<SmsHistoryMonths>();
  declined = output<void>();

  months = signal<SmsHistoryMonths>(1);
}
