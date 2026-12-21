import { Component, computed, input, output } from '@angular/core';
import type { DenominationCount } from '../../../core/models/transaction.model';
import { denominationTotal, denominationsFor } from '../../../core/utilities/denomination.util';
import { CurrencyFormatPipe } from '../../pipes/currency-format.pipe';

/**
 * Optional "how many of each note/coin" editor. Emits only rows with a
 * count; an all-zero breakdown means "not recorded".
 */
@Component({
  selector: 'app-denomination-input',
  imports: [CurrencyFormatPipe],
  template: `
    <div class="denoms" role="group" [attr.aria-label]="label()">
      @for (value of values(); track value) {
        <label class="denom">
          <span class="denom-value">{{ value | currencyFormat: symbol() }}</span>
          <span class="denom-times" aria-hidden="true">×</span>
          <input
            type="number"
            inputmode="numeric"
            min="0"
            step="1"
            class="form-control denom-count"
            [value]="countOf(value) || ''"
            placeholder="0"
            [attr.aria-label]="'Number of ' + value + ' notes or coins'"
            (input)="setCount(value, $any($event.target).value)"
          />
        </label>
      }
    </div>
    <div class="denom-total">
      Breakdown total: <strong>{{ total() | currencyFormat: symbol() }}</strong>
      @if (target() !== null && total() > 0 && total() !== target()) {
        <button type="button" class="btn btn-ghost btn-sm" (click)="useTotal.emit(total())">Use as amount</button>
      }
    </div>
  `,
  styles: [
    `.denoms { display: grid; grid-template-columns: repeat(auto-fill, minmax(8.5rem, 1fr)); gap: 0.5rem; }
     .denom { display: flex; align-items: center; gap: 0.375rem; }
     .denom-value { min-width: 3.25rem; font-weight: 600; font-size: 0.8125rem; text-align: right; }
     .denom-times { color: var(--text-tertiary); }
     .denom-count { min-width: 0; padding: 0.375rem 0.5rem; }
     .denom-total { display: flex; align-items: center; flex-wrap: wrap; gap: 0.5rem; margin-top: 0.625rem; font-size: 0.8125rem; color: var(--text-secondary); }`,
  ],
})
export class DenominationInputComponent {
  value = input<DenominationCount[]>([]);
  currencyCode = input<string>('INR');
  symbol = input<string>('₹');
  label = input<string>('Cash denominations');
  /** Amount the breakdown should add up to (offers "Use as amount" when it differs). */
  target = input<number | null>(null);

  valueChange = output<DenominationCount[]>();
  useTotal = output<number>();

  values = computed(() => denominationsFor(this.currencyCode()));
  total = computed(() => denominationTotal(this.value()));

  countOf(value: number): number {
    return this.value().find((d) => d.value === value)?.count ?? 0;
  }

  setCount(value: number, raw: string): void {
    const count = Math.max(0, Math.floor(Number(raw) || 0));
    const others = this.value().filter((d) => d.value !== value);
    this.valueChange.emit(count > 0 ? [...others, { value, count }].sort((a, b) => b.value - a.value) : others);
  }
}
